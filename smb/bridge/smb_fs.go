package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/hirochachacha/go-smb2"
)

// FileHandle is a seekable read handle suitable for http.ServeContent (HTTP Range 206).
type FileHandle interface {
	io.ReadSeekCloser
	ModTime() time.Time
	Size() int64
}

type WalkEntry struct {
	RelPath string // slash-separated, relative to share root (no leading slash)
	Dir     string // parent rel dir ("" for root)
	Name    string
	Size    int64
	ModTime time.Time
	IsDir   bool
}

type ShareBackend interface {
	ID() string
	Name() string
	Kind() string // "smb" or "local"
	Test(ctx context.Context) error
	Walk(ctx context.Context, maxFiles int, fn func(WalkEntry) error) error
	Open(ctx context.Context, relPath string) (FileHandle, error)
	Close() error
}

var ignoredDirNames = map[string]bool{
	".git":                      true,
	".svn":                      true,
	".hg":                       true,
	"node_modules":              true,
	"appdata":                   true,
	"$recycle.bin":              true,
	"#recycle":                  true,
	"@eadir":                    true,
	"system volume information": true,
	".spotlight-v100":           true,
	".trashes":                  true,
	".fseventsd":                true,
	"__macosx":                  true,
}

func isIgnoredName(name string, isDir bool) bool {
	if name == "" || name == "." || name == ".." {
		return true
	}
	lower := strings.ToLower(name)
	if isDir {
		if ignoredDirNames[lower] {
			return true
		}
		if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "@") {
			return true
		}
		return false
	}
	if strings.HasPrefix(name, "._") || lower == ".ds_store" || lower == "thumbs.db" || lower == "desktop.ini" {
		return true
	}
	return false
}

func cleanRelPath(raw string) (string, error) {
	s := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	s = strings.TrimPrefix(s, "/")
	if s == "" || s == "." {
		return "", nil
	}
	clean := path.Clean(s)
	if clean == "." {
		return "", nil
	}
	if clean == ".." || strings.HasPrefix(clean, "../") || strings.HasPrefix(clean, "/") {
		return "", fmt.Errorf("非法路径: %q", raw)
	}
	return clean, nil
}

func stableShareID(prefix, rawURL string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(rawURL)))
	return prefix + "_" + hex.EncodeToString(sum[:6])
}

func sanitizeShareID(name string, fallbackURL string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() >= 2 {
		return b.String()
	}
	return stableShareID("sh", fallbackURL)
}

// ParseShareTarget creates a ShareBackend from an smb:// or file:// URL.
func ParseShareTarget(id, name, rawURL string) (ShareBackend, error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil, errors.New("缺少共享地址")
	}
	if strings.HasPrefix(rawURL, "/") || (len(rawURL) >= 3 && rawURL[1] == ':' && (rawURL[2] == '\\' || rawURL[2] == '/')) {
		rawURL = "file://" + filepath.ToSlash(rawURL)
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("共享地址格式错误: %w", err)
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	switch scheme {
	case "smb", "cifs":
		return newSMBShare(id, name, u)
	case "file":
		return newLocalShare(id, name, u)
	default:
		return nil, fmt.Errorf("不支持的协议 %q（仅支持 smb:// 或 file://）", scheme)
	}
}

// ---------------- SMB2/SMB3 Backend ----------------

type smbConfig struct {
	addr    string
	user    string
	pass    string
	domain  string
	share   string
	subpath string // slash-separated relative prefix inside the SMB share
}

type smbShareFS struct {
	id   string
	name string
	cfg  smbConfig

	mu   sync.Mutex
	conn net.Conn
	sess *smb2.Session
	fs   *smb2.Share
}

func newSMBShare(id, name string, u *url.URL) (*smbShareFS, error) {
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return nil, errors.New("SMB 地址缺少主机名")
	}
	port := strings.TrimSpace(u.Port())
	if port == "" {
		port = "445"
	}
	trimmedPath := strings.Trim(u.Path, "/")
	if trimmedPath == "" {
		return nil, errors.New("SMB 地址缺少共享名，格式：smb://[user:pass@]host/share[/subdir]")
	}
	parts := strings.SplitN(trimmedPath, "/", 2)
	shareName := parts[0]
	subpath := ""
	if len(parts) == 2 {
		var err error
		subpath, err = cleanRelPath(parts[1])
		if err != nil {
			return nil, err
		}
	}

	var user, pass, domain string
	if u.User != nil {
		rawUser := u.User.Username()
		pass, _ = u.User.Password()
		if idx := strings.IndexAny(rawUser, ";\\"); idx >= 0 {
			domain = rawUser[:idx]
			user = rawUser[idx+1:]
		} else {
			user = rawUser
		}
	}
	if d := strings.TrimSpace(u.Query().Get("domain")); d != "" {
		domain = d
	}
	if name == "" {
		name = shareName
	}
	if id == "" {
		id = stableShareID("smb", u.String())
	}
	return &smbShareFS{
		id:   id,
		name: name,
		cfg: smbConfig{
			addr:    net.JoinHostPort(host, port),
			user:    user,
			pass:    pass,
			domain:  domain,
			share:   shareName,
			subpath: subpath,
		},
	}, nil
}

func (s *smbShareFS) ID() string   { return s.id }
func (s *smbShareFS) Name() string { return s.name }
func (s *smbShareFS) Kind() string { return "smb" }

func (s *smbShareFS) ensureMount(ctx context.Context) (*smb2.Share, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fs != nil {
		return s.fs, nil
	}
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", s.cfg.addr)
	if err != nil {
		return nil, fmt.Errorf("连接 SMB %s 失败: %w", s.cfg.addr, err)
	}
	d := &smb2.Dialer{
		Initiator: &smb2.NTLMInitiator{
			User:     s.cfg.user,
			Password: s.cfg.pass,
			Domain:   s.cfg.domain,
		},
	}
	sess, err := d.DialContext(ctx, conn)
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("SMB 登录 %s 失败（请检查用户名/密码/域）: %w", s.cfg.addr, err)
	}
	mounted, err := sess.Mount(s.cfg.share)
	if err != nil {
		_ = sess.Logoff()
		_ = conn.Close()
		return nil, fmt.Errorf("挂载 SMB 共享 %q 失败: %w", s.cfg.share, err)
	}
	s.conn = conn
	s.sess = sess
	s.fs = mounted
	return s.fs, nil
}

func (s *smbShareFS) resetMount() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fs != nil {
		_ = s.fs.Umount()
		s.fs = nil
	}
	if s.sess != nil {
		_ = s.sess.Logoff()
		s.sess = nil
	}
	if s.conn != nil {
		_ = s.conn.Close()
		s.conn = nil
	}
}

func (s *smbShareFS) Close() error {
	s.resetMount()
	return nil
}

func (s *smbShareFS) joinSMBPath(rel string) string {
	joined := rel
	if s.cfg.subpath != "" {
		if rel != "" {
			joined = s.cfg.subpath + "/" + rel
		} else {
			joined = s.cfg.subpath
		}
	}
	if joined == "" {
		return "."
	}
	return strings.ReplaceAll(joined, "/", `\`)
}

func (s *smbShareFS) Test(ctx context.Context) error {
	sh, err := s.ensureMount(ctx)
	if err != nil {
		return err
	}
	target := s.joinSMBPath("")
	if _, err := sh.Stat(target); err != nil {
		s.resetMount()
		sh, err = s.ensureMount(ctx)
		if err != nil {
			return err
		}
		if _, err := sh.Stat(target); err != nil {
			return fmt.Errorf("访问 SMB 路径 %q 失败: %w", target, err)
		}
	}
	return nil
}

func (s *smbShareFS) Walk(ctx context.Context, maxFiles int, fn func(WalkEntry) error) error {
	if maxFiles <= 0 {
		maxFiles = 50000
	}
	sh, err := s.ensureMount(ctx)
	if err != nil {
		return err
	}
	count := 0
	var walkDir func(relDir string, depth int) error
	walkDir = func(relDir string, depth int) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if depth > 16 || count >= maxFiles {
			return nil
		}
		smbDir := s.joinSMBPath(relDir)
		entries, err := sh.ReadDir(smbDir)
		if err != nil {
			if depth == 0 {
				// Root failure: reset once and retry
				s.resetMount()
				sh, err = s.ensureMount(ctx)
				if err != nil {
					return err
				}
				entries, err = sh.ReadDir(smbDir)
				if err != nil {
					return err
				}
			} else {
				return nil
			}
		}
		for _, info := range entries {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if count >= maxFiles {
				return nil
			}
			name := info.Name()
			isDir := info.IsDir()
			if isIgnoredName(name, isDir) {
				continue
			}
			rel := name
			if relDir != "" {
				rel = relDir + "/" + name
			}
			entry := WalkEntry{
				RelPath: rel,
				Dir:     relDir,
				Name:    name,
				Size:    info.Size(),
				ModTime: info.ModTime(),
				IsDir:   isDir,
			}
			if err := fn(entry); err != nil {
				return err
			}
			count++
			if isDir {
				if err := walkDir(rel, depth+1); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return walkDir("", 0)
}

type smbFileHandle struct {
	f       *smb2.File
	modTime time.Time
	size    int64
}

func (h *smbFileHandle) Read(p []byte) (int, error)             { return h.f.Read(p) }
func (h *smbFileHandle) Seek(o int64, w int) (int64, error)     { return h.f.Seek(o, w) }
func (h *smbFileHandle) Close() error                           { return h.f.Close() }
func (h *smbFileHandle) ModTime() time.Time                     { return h.modTime }
func (h *smbFileHandle) Size() int64                            { return h.size }

func (s *smbShareFS) Open(ctx context.Context, relPath string) (FileHandle, error) {
	clean, err := cleanRelPath(relPath)
	if err != nil || clean == "" {
		return nil, os.ErrNotExist
	}
	openOnce := func() (FileHandle, error) {
		sh, err := s.ensureMount(ctx)
		if err != nil {
			return nil, err
		}
		f, err := sh.Open(s.joinSMBPath(clean))
		if err != nil {
			return nil, err
		}
		st, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return nil, err
		}
		if st.IsDir() {
			_ = f.Close()
			return nil, errors.New("目标是一个目录")
		}
		return &smbFileHandle{f: f, modTime: st.ModTime(), size: st.Size()}, nil
	}
	h, err := openOnce()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		// Retry once on transient broken SMB connection
		s.resetMount()
		h, err = openOnce()
	}
	return h, err
}

// ---------------- Local / Mounted SMB Folder Backend (file://) ----------------

type localShareFS struct {
	id   string
	name string
	root string
}

func newLocalShare(id, name string, u *url.URL) (*localShareFS, error) {
	p := u.Path
	if u.Host != "" && u.Host != "localhost" {
		p = "/" + u.Host + p
	}
	p = filepath.Clean(filepath.FromSlash(p))
	if p == "" || p == "." {
		return nil, errors.New("本地挂载路径为空")
	}
	if name == "" {
		name = filepath.Base(p)
	}
	if id == "" {
		id = stableShareID("fs", p)
	}
	return &localShareFS{id: id, name: name, root: p}, nil
}

func (l *localShareFS) ID() string   { return l.id }
func (l *localShareFS) Name() string { return l.name }
func (l *localShareFS) Kind() string { return "local" }
func (l *localShareFS) Close() error { return nil }

func (l *localShareFS) Test(_ context.Context) error {
	st, err := os.Stat(l.root)
	if err != nil {
		return fmt.Errorf("无法访问挂载目录 %q: %w", l.root, err)
	}
	if !st.IsDir() {
		return fmt.Errorf("%q 不是目录", l.root)
	}
	return nil
}

func (l *localShareFS) Walk(ctx context.Context, maxFiles int, fn func(WalkEntry) error) error {
	if maxFiles <= 0 {
		maxFiles = 50000
	}
	count := 0
	return filepath.WalkDir(l.root, func(p string, d fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			if p == l.root {
				return err
			}
			return nil
		}
		if p == l.root {
			return nil
		}
		if count >= maxFiles {
			return filepath.SkipAll
		}
		name := d.Name()
		isDir := d.IsDir()
		if isIgnoredName(name, isDir) {
			if isDir {
				return filepath.SkipDir
			}
			return nil
		}
		relFS, err := filepath.Rel(l.root, p)
		if err != nil {
			return nil
		}
		rel := filepath.ToSlash(relFS)
		dir := path.Dir(rel)
		if dir == "." {
			dir = ""
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		count++
		return fn(WalkEntry{
			RelPath: rel,
			Dir:     dir,
			Name:    name,
			Size:    info.Size(),
			ModTime: info.ModTime(),
			IsDir:   isDir,
		})
	})
}

type localFileHandle struct {
	*os.File
	modTime time.Time
	size    int64
}

func (h *localFileHandle) ModTime() time.Time { return h.modTime }
func (h *localFileHandle) Size() int64        { return h.size }

func (l *localShareFS) Open(_ context.Context, relPath string) (FileHandle, error) {
	clean, err := cleanRelPath(relPath)
	if err != nil || clean == "" {
		return nil, os.ErrNotExist
	}
	abs := filepath.Join(l.root, filepath.FromSlash(clean))
	relCheck, err := filepath.Rel(l.root, abs)
	if err != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(os.PathSeparator)) {
		return nil, os.ErrPermission
	}
	f, err := os.Open(abs)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	if st.IsDir() {
		_ = f.Close()
		return nil, errors.New("目标是一个目录")
	}
	return &localFileHandle{File: f, modTime: st.ModTime(), size: st.Size()}, nil
}
