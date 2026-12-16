package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type multiFlag []string

func (m *multiFlag) String() string { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error {
	*m = append(*m, v)
	return nil
}

type configFile struct {
	Listen       string `json:"listen"`
	Token        string `json:"token"`
	AllowDynamic *bool  `json:"allow_dynamic"`
	Shares       []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		URL  string `json:"url"`
	} `json:"shares"`
}

func isLoopbackListen(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	host = strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]"))
	if host == "localhost" {
		return true
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

func main() {
	var (
		listen     = flag.String("listen", "127.0.0.1:4322", "HTTP listen address")
		token      = flag.String("token", os.Getenv("SMB_BRIDGE_TOKEN"), "Optional API auth token")
		cfgPath    = flag.String("config", "", "Optional JSON config file path")
		dynFlag    = flag.String("allow-dynamic", "auto", "Allow plugin to register smb:// targets dynamically (auto|true|false)")
		cacheTTL   = flag.Duration("cache-ttl", 5*time.Minute, "In-memory media index cache TTL")
		maxFiles   = flag.Int("max-files", 50000, "Max entries indexed per share")
		shareFlags multiFlag
	)
	flag.Var(&shareFlags, "share", "Pre-configured share in format 'Name=smb://user:pass@host/share[/sub]' or 'Name=file:///Volumes/NAS' (repeatable)")
	flag.Parse()

	listenAddr := strings.TrimSpace(*listen)
	apiToken := strings.TrimSpace(*token)
	var cfg configFile
	if *cfgPath != "" {
		raw, err := os.ReadFile(*cfgPath)
		if err != nil {
			log.Fatalf("读取配置文件失败: %v", err)
		}
		if err := json.Unmarshal(raw, &cfg); err != nil {
			log.Fatalf("解析配置文件失败: %v", err)
		}
		if cfg.Listen != "" && listenAddr == "127.0.0.1:4322" {
			listenAddr = cfg.Listen
		}
		if cfg.Token != "" && apiToken == "" {
			apiToken = cfg.Token
		}
	}

	allowDynamic := isLoopbackListen(listenAddr)
	if cfg.AllowDynamic != nil {
		allowDynamic = *cfg.AllowDynamic
	}
	switch strings.ToLower(strings.TrimSpace(*dynFlag)) {
	case "true", "1", "yes":
		allowDynamic = true
	case "false", "0", "no":
		allowDynamic = false
	}

	srv := NewBridgeServer(BridgeOptions{
		Token:        apiToken,
		AllowDynamic: allowDynamic,
		CacheTTL:     *cacheTTL,
		MaxFiles:     *maxFiles,
	})
	defer srv.Close()

	for _, sc := range cfg.Shares {
		id := strings.TrimSpace(sc.ID)
		if id == "" {
			id = sanitizeShareID(sc.Name, sc.URL)
		}
		backend, err := ParseShareTarget(id, sc.Name, sc.URL)
		if err != nil {
			log.Fatalf("共享配置 %q 无效: %v", sc.Name, err)
		}
		srv.RegisterBackend(backend)
		log.Printf("已挂载预设共享 [%s] %s (%s)", backend.ID(), backend.Name(), backend.Kind())
	}

	for _, raw := range shareFlags {
		name, target, ok := strings.Cut(raw, "=")
		if !ok {
			target = raw
			name = ""
		}
		id := sanitizeShareID(name, target)
		backend, err := ParseShareTarget(id, strings.TrimSpace(name), strings.TrimSpace(target))
		if err != nil {
			log.Fatalf("--share %q 无效: %v", raw, err)
		}
		srv.RegisterBackend(backend)
		log.Printf("已挂载预设共享 [%s] %s (%s)", backend.ID(), backend.Name(), backend.Kind())
	}

	httpSrv := &http.Server{
		Addr:              listenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	}()

	log.Printf("MyDouyin SMB Bridge v%s 监听 http://%s (allow_dynamic=%v, auth=%v)", bridgeVersion, listenAddr, allowDynamic, apiToken != "")
	if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "启动失败: %v\n", err)
		os.Exit(1)
	}
}
