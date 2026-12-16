package main

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

const bridgeVersion = "0.1.0"

var mediaMimeTypes = map[string]string{
	"mp4":  "video/mp4",
	"m4v":  "video/x-m4v",
	"mkv":  "video/x-matroska",
	"webm": "video/webm",
	"mov":  "video/quicktime",
	"avi":  "video/x-msvideo",
	"flv":  "video/x-flv",
	"ts":   "video/mp2t",
	"m2ts": "video/mp2t",
	"wmv":  "video/x-ms-wmv",
	"mpg":  "video/mpeg",
	"mpeg": "video/mpeg",
	"mp3":  "audio/mpeg",
	"flac": "audio/flac",
	"m4a":  "audio/mp4",
	"aac":  "audio/aac",
	"wav":  "audio/wav",
	"ogg":  "audio/ogg",
	"opus": "audio/opus",
	"wma":  "audio/x-ms-wma",
	"jpg":  "image/jpeg",
	"jpeg": "image/jpeg",
	"png":  "image/png",
	"webp": "image/webp",
	"gif":  "image/gif",
	"bmp":  "image/bmp",
	"heic": "image/heic",
}

type BridgeServer struct {
	token        string
	allowDynamic bool
	cacheTTL     time.Duration
	maxFiles     int

	mu     sync.RWMutex
	order  []string
	shares map[string]*ShareIndex
}

type BridgeOptions struct {
	Token        string
	AllowDynamic bool
	CacheTTL     time.Duration
	MaxFiles     int
}

func NewBridgeServer(opts BridgeOptions) *BridgeServer {
	if opts.CacheTTL <= 0 {
		opts.CacheTTL = 5 * time.Minute
	}
	if opts.MaxFiles <= 0 {
		opts.MaxFiles = 50000
	}
	return &BridgeServer{
		token:        strings.TrimSpace(opts.Token),
		allowDynamic: opts.AllowDynamic,
		cacheTTL:     opts.CacheTTL,
		maxFiles:     opts.MaxFiles,
		shares:       map[string]*ShareIndex{},
	}
}

func (b *BridgeServer) RegisterBackend(backend ShareBackend) {
	b.mu.Lock()
	defer b.mu.Unlock()
	id := backend.ID()
	if prev, ok := b.shares[id]; ok {
		_ = prev.backend.Close()
		b.shares[id] = NewShareIndex(backend, b.cacheTTL, b.maxFiles)
		return
	}
	b.order = append(b.order, id)
	b.shares[id] = NewShareIndex(backend, b.cacheTTL, b.maxFiles)
}

func (b *BridgeServer) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, s := range b.shares {
		_ = s.backend.Close()
	}
	b.shares = map[string]*ShareIndex{}
	b.order = nil
}

func (b *BridgeServer) getShare(id string) (*ShareIndex, bool) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	s, ok := b.shares[id]
	return s, ok
}

func (b *BridgeServer) listShares(filterID string) []*ShareIndex {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if filterID != "" {
		if s, ok := b.shares[filterID]; ok {
			return []*ShareIndex{s}
		}
		return nil
	}
	out := make([]*ShareIndex, 0, len(b.order))
	for _, id := range b.order {
		if s, ok := b.shares[id]; ok {
			out = append(out, s)
		}
	}
	return out
}

func (b *BridgeServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/health", b.withAuth(b.handleHealth))
	mux.HandleFunc("POST /api/v1/shares", b.withAuth(b.handleRegisterShare))
	mux.HandleFunc("GET /api/v1/search", b.withAuth(b.handleSearch))
	mux.HandleFunc("GET /api/v1/list", b.withAuth(b.handleList))
	mux.HandleFunc("GET /api/v1/raw", b.withAuth(b.handleRaw))
	mux.HandleFunc("HEAD /api/v1/raw", b.withAuth(b.handleRaw))
	return mux
}

func (b *BridgeServer) authorized(r *http.Request) bool {
	if b.token == "" {
		return true
	}
	match := func(cand string) bool {
		return len(cand) == len(b.token) && subtle.ConstantTimeCompare([]byte(cand), []byte(b.token)) == 1
	}
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(auth), "bearer ") {
		if match(strings.TrimSpace(auth[7:])) {
			return true
		}
	}
	if strings.HasPrefix(strings.ToLower(auth), "basic ") {
		if raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(auth[6:])); err == nil {
			user, pass, _ := strings.Cut(string(raw), ":")
			if match(pass) || match(user) {
				return true
			}
		}
	}
	if qtok := strings.TrimSpace(r.URL.Query().Get("token")); qtok != "" && match(qtok) {
		return true
	}
	return false
}

func (b *BridgeServer) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !b.authorized(r) {
			w.Header().Set("WWW-Authenticate", `Basic realm="MyDouyin-SMB-Bridge"`)
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "桥接认证失败（Token 不正确）"})
			return
		}
		next(w, r)
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (b *BridgeServer) handleHealth(w http.ResponseWriter, _ *http.Request) {
	list := b.listShares("")
	type shareInfo struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		Kind  string `json:"kind"`
		Ready bool   `json:"ready"`
		Count int    `json:"count"`
	}
	shares := make([]shareInfo, 0, len(list))
	for _, s := range list {
		ready, count := s.Status()
		shares = append(shares, shareInfo{
			ID:    s.backend.ID(),
			Name:  s.backend.Name(),
			Kind:  s.backend.Kind(),
			Ready: ready,
			Count: count,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"version":       bridgeVersion,
		"allow_dynamic": b.allowDynamic,
		"shares":        shares,
	})
}

func (b *BridgeServer) handleRegisterShare(w http.ResponseWriter, r *http.Request) {
	if !b.allowDynamic {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "该桥接服务端未开启 --allow-dynamic，请直接连接服务端已配置的共享"})
		return
	}
	var req struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		URL  string `json:"url"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求 JSON 无效: " + err.Error()})
		return
	}
	backend, err := ParseShareTarget(strings.TrimSpace(req.ID), strings.TrimSpace(req.Name), strings.TrimSpace(req.URL))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if err := backend.Test(ctx); err != nil {
		_ = backend.Close()
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	b.RegisterBackend(backend)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"id":   backend.ID(),
		"name": backend.Name(),
		"kind": backend.Kind(),
	})
}

func (b *BridgeServer) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	shareFilter := strings.TrimSpace(q.Get("share"))
	kind := strings.ToLower(strings.TrimSpace(q.Get("kind")))
	if kind == "" {
		kind = "all"
	}
	extFilter := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(q.Get("ext"))), ".")
	sortBy := strings.ToLower(strings.TrimSpace(q.Get("sort")))
	if sortBy != "size" && sortBy != "name" {
		sortBy = "date_modified"
	}
	asc := q.Get("asc") == "1" || q.Get("asc") == "true"
	offset := parseIntParam(q.Get("offset"), 0, 0, 1000000)
	limit := parseIntParam(q.Get("limit"), 24, 1, 200)
	refresh := q.Get("refresh") == "1"

	rawText := strings.ToLower(strings.TrimSpace(q.Get("q")))
	var tokens []string
	if rawText != "" {
		tokens = strings.Fields(rawText)
	}

	targets := b.listShares(shareFilter)
	if len(targets) == 0 {
		if shareFilter != "" {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "share_not_found"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"total": 0, "items": []IndexItem{}})
		return
	}

	var (
		matched  []IndexItem
		okCount  int
		firstErr error
	)
	for _, s := range targets {
		snap, err := s.GetSnapshot(r.Context(), refresh)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		okCount++
		switch kind {
		case "dirs", "folders":
			for _, it := range snap.dirs {
				if matchesQueryTokens(it, tokens) {
					matched = append(matched, it)
				}
			}
		case "albums":
			for _, it := range snap.albums {
				if matchesQueryTokens(it, tokens) {
					matched = append(matched, it)
				}
			}
		default:
			for _, it := range snap.files {
				if kind == "videos" || kind == "video" {
					if it.MediaKind != "video" {
						continue
					}
				} else if kind == "music" || kind == "audio" {
					if it.MediaKind != "audio" {
						continue
					}
				} else if kind == "images" || kind == "image" {
					if it.MediaKind != "image" {
						continue
					}
				}
				if !matchesExt(it.Ext, extFilter) {
					continue
				}
				if matchesQueryTokens(it, tokens) {
					matched = append(matched, it)
				}
			}
		}
	}
	if okCount == 0 && firstErr != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": firstErr.Error()})
		return
	}

	sortIndexItems(matched, sortBy, asc)
	total := len(matched)
	if offset >= total {
		writeJSON(w, http.StatusOK, map[string]any{"total": total, "items": []IndexItem{}})
		return
	}
	end := offset + limit
	if end > total {
		end = total
	}
	writeJSON(w, http.StatusOK, map[string]any{"total": total, "items": matched[offset:end]})
}

func (b *BridgeServer) handleList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	shareID := strings.TrimSpace(q.Get("share"))
	if shareID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 share 参数"})
		return
	}
	s, ok := b.getShare(shareID)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "share_not_found"})
		return
	}
	dir, err := cleanRelPath(q.Get("dir"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	kind := strings.ToLower(strings.TrimSpace(q.Get("kind")))
	if kind == "" {
		kind = "all"
	}
	recursive := q.Get("recursive") == "1"
	limit := parseIntParam(q.Get("limit"), 500, 1, 2000)

	snap, err := s.GetSnapshot(r.Context(), false)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}

	matchKind := func(mk string) bool {
		switch kind {
		case "videos", "video":
			return mk == "video"
		case "music", "audio":
			return mk == "audio"
		case "images", "image":
			return mk == "image"
		case "playable":
			return mk == "video" || mk == "audio"
		default:
			return true
		}
	}

	collect := func(rec bool) []IndexItem {
		var out []IndexItem
		prefix := dir + "/"
		for _, it := range snap.files {
			if !matchKind(it.MediaKind) {
				continue
			}
			if rec {
				if dir != "" && it.Dir != dir && !strings.HasPrefix(it.Dir, prefix) {
					continue
				}
			} else {
				if it.Dir != dir {
					continue
				}
			}
			out = append(out, it)
		}
		return out
	}

	items := collect(recursive)
	if len(items) == 0 && !recursive && dir != "" {
		items = collect(true)
	}
	sortIndexItems(items, "name", true)
	total := len(items)
	if len(items) > limit {
		items = items[:limit]
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"total": total,
		"dir":   dir,
		"items": items,
	})
}

func (b *BridgeServer) handleRaw(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	shareID := strings.TrimSpace(q.Get("share"))
	relPath := strings.TrimSpace(q.Get("path"))
	if shareID == "" || relPath == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 share 或 path 参数"})
		return
	}
	s, ok := b.getShare(shareID)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "share_not_found"})
		return
	}
	fh, err := s.backend.Open(r.Context(), relPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			http.Error(w, "Not Found", http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer fh.Close()

	baseName := path.Base(strings.ReplaceAll(relPath, "\\", "/"))
	ext := extOfName(baseName)
	if ct, ok := mediaMimeTypes[ext]; ok {
		w.Header().Set("Content-Type", ct)
	} else if ct := mime.TypeByExtension("." + ext); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Accept-Ranges", "bytes")
	http.ServeContent(w, r, baseName, fh.ModTime(), fh)
}

func parseIntParam(raw string, def, minVal, maxVal int) int {
	if strings.TrimSpace(raw) == "" {
		return def
	}
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return def
	}
	if n < minVal {
		return minVal
	}
	if n > maxVal {
		return maxVal
	}
	return n
}
