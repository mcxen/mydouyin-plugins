package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseShareTargetSMB(t *testing.T) {
	b, err := ParseShareTarget("", "NAS", "smb://WORKGROUP;alice:pass123@10.0.0.2:445/Media/Movies")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	sf, ok := b.(*smbShareFS)
	if !ok {
		t.Fatalf("expected *smbShareFS, got %T", b)
	}
	if sf.cfg.addr != "10.0.0.2:445" || sf.cfg.domain != "WORKGROUP" || sf.cfg.user != "alice" || sf.cfg.pass != "pass123" || sf.cfg.share != "Media" || sf.cfg.subpath != "Movies" {
		t.Fatalf("unexpected smbConfig: %+v", sf.cfg)
	}
	if got := sf.joinSMBPath("SciFi/Ep1.mp4"); got != `Movies\SciFi\Ep1.mp4` {
		t.Fatalf("joinSMBPath got %q", got)
	}

	if _, err := ParseShareTarget("", "Bad", "smb://10.0.0.2"); err == nil {
		t.Fatal("expected error for missing share name")
	}
	if _, err := cleanRelPath("../etc/passwd"); err == nil {
		t.Fatal("expected error for path traversal")
	}
}

func TestBridgeHTTPWorkflow(t *testing.T) {
	root := t.TempDir()
	mustWrite := func(rel string, data []byte) {
		t.Helper()
		full := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite("Movies/SciFi/Episode 1.mp4", bytes.Repeat([]byte("A"), 4096))
	mustWrite("Movies/SciFi/Episode 2.mkv", bytes.Repeat([]byte("B"), 8192))
	mustWrite("Movies/SciFi/Episode 10.mp4", bytes.Repeat([]byte("C"), 12288))
	mustWrite("Music/HiFi/01.flac", bytes.Repeat([]byte("D"), 2048))
	mustWrite("Photos/Trip/IMG_1.jpg", []byte("jpg1"))
	mustWrite("Photos/Trip/IMG_2.png", []byte("png2"))
	mustWrite("Photos/Trip/IMG_10.jpg", []byte("jpg10"))
	mustWrite("node_modules/ignored/video.mp4", []byte("skip"))

	srv := NewBridgeServer(BridgeOptions{
		Token:        "topsecret",
		AllowDynamic: true,
		CacheTTL:     time.Minute,
	})
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Auth required
	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", resp.StatusCode)
	}

	// 2. Dynamic register via Bearer token
	regBody := `{"name":"TestShare","url":"file://` + filepath.ToSlash(root) + `"}`
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/shares", strings.NewReader(regBody))
	req.Header.Set("Authorization", "Bearer topsecret")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var regRes struct {
		OK   bool   `json:"ok"`
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&regRes)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !regRes.OK || regRes.ID == "" {
		t.Fatalf("register failed: status=%d res=%+v", resp.StatusCode, regRes)
	}

	// 3. Search videos sorted by name (natural sort: 1 < 2 < 10) + node_modules ignored
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/search?kind=videos&sort=name&asc=1", nil)
	req.Header.Set("Authorization", "Bearer topsecret")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var searchRes struct {
		Total int         `json:"total"`
		Items []IndexItem `json:"items"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&searchRes)
	resp.Body.Close()
	if searchRes.Total != 3 {
		t.Fatalf("expected 3 videos (ignoring node_modules), got %d", searchRes.Total)
	}
	if searchRes.Items[0].Name != "Episode 1.mp4" || searchRes.Items[1].Name != "Episode 2.mkv" || searchRes.Items[2].Name != "Episode 10.mp4" {
		t.Fatalf("natural sort failed: %+v", searchRes.Items)
	}

	// 4. Dirs & Albums separation
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/search?kind=dirs", nil)
	req.Header.Set("Authorization", "Bearer topsecret")
	resp, _ = http.DefaultClient.Do(req)
	_ = json.NewDecoder(resp.Body).Decode(&searchRes)
	resp.Body.Close()
	if searchRes.Total != 2 {
		t.Fatalf("expected 2 playable media dirs (SciFi + HiFi), got %d", searchRes.Total)
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/search?kind=albums", nil)
	req.Header.Set("Authorization", "Bearer topsecret")
	resp, _ = http.DefaultClient.Do(req)
	_ = json.NewDecoder(resp.Body).Decode(&searchRes)
	resp.Body.Close()
	if searchRes.Total != 1 || searchRes.Items[0].Name != "Trip" {
		t.Fatalf("expected 1 album 'Trip', got %+v", searchRes)
	}

	// 5. Raw streaming with Range 206 + Basic auth (Go image client style)
	rawURL := ts.URL + "/api/v1/raw?share=" + regRes.ID + "&path=Movies/SciFi/Episode%201.mp4"
	req, _ = http.NewRequest(http.MethodGet, rawURL, nil)
	req.SetBasicAuth("_", "topsecret")
	req.Header.Set("Range", "bytes=0-1023")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d", resp.StatusCode)
	}
	if len(body) != 1024 {
		t.Fatalf("expected 1024 bytes, got %d", len(body))
	}
	if ct := resp.Header.Get("Content-Type"); ct != "video/mp4" {
		t.Fatalf("expected video/mp4, got %q", ct)
	}

	// 6. Path traversal blocked
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/raw?share="+regRes.ID+"&path=../../etc/passwd", nil)
	req.Header.Set("Authorization", "Bearer topsecret")
	resp, _ = http.DefaultClient.Do(req)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on traversal, got %d", resp.StatusCode)
	}
}
