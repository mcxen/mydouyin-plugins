package main

import (
	"context"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	videoExts = map[string]bool{
		"mp4": true, "mkv": true, "avi": true, "mov": true, "m4v": true,
		"webm": true, "flv": true, "ts": true, "wmv": true, "rmvb": true,
		"mpg": true, "mpeg": true, "m2ts": true,
	}
	audioExts = map[string]bool{
		"mp3": true, "flac": true, "m4a": true, "aac": true, "wav": true,
		"ogg": true, "opus": true, "wma": true,
	}
	imageExts = map[string]bool{
		"jpg": true, "jpeg": true, "png": true, "webp": true, "bmp": true,
		"gif": true, "heic": true,
	}
)

func extOfName(name string) string {
	ext := strings.TrimPrefix(strings.ToLower(path.Ext(name)), ".")
	return ext
}

func mediaKindOf(ext string) string {
	if videoExts[ext] {
		return "video"
	}
	if audioExts[ext] {
		return "audio"
	}
	if imageExts[ext] {
		return "image"
	}
	return ""
}

type IndexItem struct {
	ShareID    string `json:"share_id"`
	ShareName  string `json:"share_name"`
	Type       string `json:"type"` // "file" or "dir"
	Path       string `json:"path"`
	Dir        string `json:"dir"`
	Name       string `json:"name"`
	Ext        string `json:"ext,omitempty"`
	MediaKind  string `json:"media_kind,omitempty"` // "video", "audio", "image", ""
	Size       int64  `json:"size,omitempty"`
	ModTimeMs  int64  `json:"mod_time_ms"`
	VideoCount int    `json:"video_count,omitempty"`
	AudioCount int    `json:"audio_count,omitempty"`
	ImageCount int    `json:"image_count,omitempty"`
}

type shareSnapshot struct {
	files     []IndexItem
	dirs      []IndexItem
	albums    []IndexItem
	builtAt   time.Time
	itemCount int
}

type ShareIndex struct {
	backend  ShareBackend
	ttl      time.Duration
	maxFiles int

	mu       sync.RWMutex
	snap     *shareSnapshot
	building bool
	waitCh   chan struct{}
}

func NewShareIndex(backend ShareBackend, ttl time.Duration, maxFiles int) *ShareIndex {
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	if maxFiles <= 0 {
		maxFiles = 50000
	}
	return &ShareIndex{
		backend:  backend,
		ttl:      ttl,
		maxFiles: maxFiles,
	}
}

func (si *ShareIndex) Status() (ready bool, count int) {
	si.mu.RLock()
	defer si.mu.RUnlock()
	if si.snap == nil {
		return false, 0
	}
	return true, si.snap.itemCount
}

func (si *ShareIndex) GetSnapshot(ctx context.Context, forceRefresh bool) (*shareSnapshot, error) {
	for {
		si.mu.Lock()
		if !forceRefresh && si.snap != nil && time.Since(si.snap.builtAt) < si.ttl {
			snap := si.snap
			si.mu.Unlock()
			return snap, nil
		}
		if si.building {
			ch := si.waitCh
			si.mu.Unlock()
			select {
			case <-ch:
				forceRefresh = false
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		si.building = true
		si.waitCh = make(chan struct{})
		si.mu.Unlock()

		snap, err := si.rebuild(ctx)

		si.mu.Lock()
		if err == nil {
			si.snap = snap
		}
		si.building = false
		close(si.waitCh)
		si.waitCh = nil
		si.mu.Unlock()

		if err != nil {
			return nil, err
		}
		return snap, nil
	}
}

func (si *ShareIndex) rebuild(ctx context.Context) (*shareSnapshot, error) {
	type dirAgg struct {
		path       string
		parent     string
		name       string
		modTimeMs  int64
		videoCount int
		audioCount int
		imageCount int
	}

	var files []IndexItem
	dirMap := map[string]*dirAgg{}

	ensureDir := func(relDir string, modMs int64) *dirAgg {
		if relDir == "" {
			return nil
		}
		agg, ok := dirMap[relDir]
		if !ok {
			parent := path.Dir(relDir)
			if parent == "." {
				parent = ""
			}
			agg = &dirAgg{
				path:      relDir,
				parent:    parent,
				name:      path.Base(relDir),
				modTimeMs: modMs,
			}
			dirMap[relDir] = agg
		} else if modMs > agg.modTimeMs {
			agg.modTimeMs = modMs
		}
		return agg
	}

	shareID := si.backend.ID()
	shareName := si.backend.Name()

	err := si.backend.Walk(ctx, si.maxFiles, func(e WalkEntry) error {
		modMs := e.ModTime.UnixMilli()
		if e.IsDir {
			ensureDir(e.RelPath, modMs)
			return nil
		}
		ext := extOfName(e.Name)
		mk := mediaKindOf(ext)
		if mk == "" {
			return nil
		}
		files = append(files, IndexItem{
			ShareID:   shareID,
			ShareName: shareName,
			Type:      "file",
			Path:      e.RelPath,
			Dir:       e.Dir,
			Name:      e.Name,
			Ext:       ext,
			MediaKind: mk,
			Size:      e.Size,
			ModTimeMs: modMs,
		})
		if agg := ensureDir(e.Dir, modMs); agg != nil {
			switch mk {
			case "video":
				agg.videoCount++
			case "audio":
				agg.audioCount++
			case "image":
				agg.imageCount++
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	var dirs []IndexItem
	var albums []IndexItem
	for _, agg := range dirMap {
		if agg.videoCount+agg.audioCount > 0 {
			dirs = append(dirs, IndexItem{
				ShareID:    shareID,
				ShareName:  shareName,
				Type:       "dir",
				Path:       agg.path,
				Dir:        agg.parent,
				Name:       agg.name,
				ModTimeMs:  agg.modTimeMs,
				VideoCount: agg.videoCount,
				AudioCount: agg.audioCount,
				ImageCount: agg.imageCount,
			})
		}
		if agg.imageCount > 0 {
			albums = append(albums, IndexItem{
				ShareID:    shareID,
				ShareName:  shareName,
				Type:       "dir",
				Path:       agg.path,
				Dir:        agg.parent,
				Name:       agg.name,
				ModTimeMs:  agg.modTimeMs,
				VideoCount: agg.videoCount,
				AudioCount: agg.audioCount,
				ImageCount: agg.imageCount,
			})
		}
	}

	return &shareSnapshot{
		files:     files,
		dirs:      dirs,
		albums:    albums,
		builtAt:   time.Now(),
		itemCount: len(files),
	}, nil
}

func matchesQueryTokens(item IndexItem, tokens []string) bool {
	if len(tokens) == 0 {
		return true
	}
	hay := strings.ToLower(item.Path + " " + item.ShareName)
	for _, tok := range tokens {
		if !strings.Contains(hay, tok) {
			return false
		}
	}
	return true
}

func matchesExt(ext, filter string) bool {
	if filter == "" {
		return true
	}
	if filter == "jpg" || filter == "jpeg" {
		return ext == "jpg" || ext == "jpeg"
	}
	return ext == filter
}

func naturalCompare(a, b string) int {
	sa := strings.ToLower(a)
	sb := strings.ToLower(b)
	ia, ib := 0, 0
	for ia < len(sa) && ib < len(sb) {
		ca, cb := sa[ia], sb[ib]
		da := ca >= '0' && ca <= '9'
		db := cb >= '0' && cb <= '9'
		if da && db {
			ea, eb := ia, ib
			for ea < len(sa) && sa[ea] >= '0' && sa[ea] <= '9' {
				ea++
			}
			for eb < len(sb) && sb[eb] >= '0' && sb[eb] <= '9' {
				eb++
			}
			na, errA := strconv.ParseUint(sa[ia:ea], 10, 64)
			nb, errB := strconv.ParseUint(sb[ib:eb], 10, 64)
			if errA == nil && errB == nil && na != nb {
				if na < nb {
					return -1
				}
				return 1
			}
			if ea-ia != eb-ib {
				if ea-ia < eb-ib {
					return -1
				}
				return 1
			}
			ia, ib = ea, eb
		} else {
			if ca != cb {
				if ca < cb {
					return -1
				}
				return 1
			}
			ia++
			ib++
		}
	}
	switch {
	case len(sa) < len(sb):
		return -1
	case len(sa) > len(sb):
		return 1
	default:
		return 0
	}
}

func sortIndexItems(items []IndexItem, sortBy string, asc bool) {
	sort.Slice(items, func(i, j int) bool {
		a, b := items[i], items[j]
		var cmp int
		switch sortBy {
		case "size":
			switch {
			case a.Size < b.Size:
				cmp = -1
			case a.Size > b.Size:
				cmp = 1
			}
		case "name":
			cmp = naturalCompare(a.Name, b.Name)
		default:
			switch {
			case a.ModTimeMs < b.ModTimeMs:
				cmp = -1
			case a.ModTimeMs > b.ModTimeMs:
				cmp = 1
			}
		}
		if cmp == 0 {
			cmp = naturalCompare(a.Name, b.Name)
		}
		if asc {
			return cmp < 0
		}
		return cmp > 0
	})
}
