package agent

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestCheckCIDR(t *testing.T) {
	ok := []string{"192.168.1.0/24", "10.20.0.0/20", "172.16.5.0/28", "100.64.0.1/32", "fd00:1::/120"}
	for _, s := range ok {
		if _, err := CheckCIDR(s); err != nil {
			t.Errorf("%s: %v", s, err)
		}
	}
	bad := []string{"8.8.8.0/24", "0.0.0.0/0", "10.0.0.0/8", "192.168.1.5/24", "127.0.0.0/24", "2001:db8::/120",
		"fd00::/64", "x", "192.168.0.0/16", "::ffff:192.168.1.0/120"}
	for _, s := range bad {
		if _, err := CheckCIDR(s); !errors.Is(err, ErrCIDR) {
			t.Errorf("%s accepted", s)
		}
	}
	if _, err := CheckCIDRs([]string{"192.168.1.0/24", "8.8.8.8/32"}); err == nil {
		t.Error("list with a public cidr accepted")
	}
	if _, err := CheckCIDRs([]string{"10.0.0.0/30", "10.0.0.4/30", "10.0.0.8/30", "10.0.0.12/30", "10.0.0.16/30"}); err == nil {
		t.Error("too many cidrs accepted")
	}
}

func TestHostsAndAllowed(t *testing.T) {
	p, _ := CheckCIDRs([]string{"192.168.1.0/30", "192.168.1.8/31", "192.168.1.20/32"})
	got := Hosts(p)
	want := []string{"192.168.1.1", "192.168.1.2", "192.168.1.8", "192.168.1.9", "192.168.1.20"}
	if len(got) != len(want) {
		t.Fatalf("hosts %v", got)
	}
	for i := range want {
		if got[i].String() != want[i] {
			t.Fatalf("hosts %v", got)
		}
	}
	if len(Hosts(mustPrefixes(t, "192.168.0.0/20"))) != 4094 {
		t.Error("a /20 should have 4094 hosts")
	}
	if Allowed(p, netip.MustParseAddr("192.168.1.4")) || !Allowed(p, netip.MustParseAddr("192.168.1.2")) {
		t.Error("Allowed wrong")
	}
}

func mustPrefixes(t *testing.T, s ...string) []netip.Prefix {
	t.Helper()
	p, err := CheckCIDRs(s)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestParseARP(t *testing.T) {
	table := `IP address       HW type     Flags       HW address            Mask     Device
192.168.1.1      0x1         0x2         AA:BB:CC:DD:EE:01     *        eth0
192.168.1.7      0x1         0x0         00:00:00:00:00:00     *        eth0
not-an-ip        0x1         0x2         aa:bb:cc:dd:ee:02     *        eth0
192.168.1.9      0x1         0x2         aa:bb:cc:dd:ee:09     *        eth0
short line
`
	got := ParseARP(strings.NewReader(table))
	if len(got) != 2 || got[netip.MustParseAddr("192.168.1.1")] != "aa:bb:cc:dd:ee:01" {
		t.Fatalf("%v", got)
	}
}

// fakeConn satisfies net.Conn for a successful dial.
type fakeConn struct{ net.Conn }

func (fakeConn) Close() error { return nil }

// fakeLAN: host → open ports; hosts not listed time out; listed hosts refuse closed ports.
func fakeLAN(open map[string][]int) (Dialer, *[]string, *sync.Mutex) {
	var mu sync.Mutex
	var calls []string
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		mu.Lock()
		calls = append(calls, address)
		mu.Unlock()
		host, port, _ := net.SplitHostPort(address)
		ports, up := open[host]
		if !up {
			<-ctx.Done()
			return nil, ctx.Err()
		}
		for _, p := range ports {
			if port == itoa(p) {
				return fakeConn{}, nil
			}
		}
		return nil, &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED}
	}, &calls, &mu
}

func itoa(i int) string { b, _ := json.Marshal(i); return string(b) }

func TestScan(t *testing.T) {
	dial, calls, mu := fakeLAN(map[string][]int{
		"192.168.50.1": {53, 80},
		"192.168.50.2": {22, 445},
	})
	s := &Scanner{
		Prefixes:     mustPrefixes(t, "192.168.50.0/29"),
		Ports:        []int{22, 53, 80, 445, 3389},
		ProbePorts:   []int{80, 22},
		ProbeTimeout: 20 * time.Millisecond,
		PortTimeout:  20 * time.Millisecond,
		Concurrency:  8,
		Dial:         dial,
		ReadARP: func() map[netip.Addr]string {
			// .3 dropped every probe but answered ARP.
			return map[netip.Addr]string{
				netip.MustParseAddr("192.168.50.1"): "aa:bb:cc:00:00:01",
				netip.MustParseAddr("192.168.50.3"): "aa:bb:cc:00:00:03",
			}
		},
		LookupAddr: func(ctx context.Context, addr string) ([]string, error) {
			if addr == "192.168.50.1" {
				return []string{"router.lan."}, nil
			}
			return nil, errors.New("nx")
		},
	}
	res, err := s.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	devs := res.Devices
	if len(devs) != 3 {
		t.Fatalf("devices %+v", devs)
	}
	if devs[0].IP != "192.168.50.1" || devs[0].MAC != "aa:bb:cc:00:00:01" || devs[0].Hostname != "router.lan" ||
		len(devs[0].OpenPorts) != 2 || devs[0].OpenPorts[0] != 53 {
		t.Errorf("router %+v", devs[0])
	}
	if devs[1].OpenPorts[1] != 445 || devs[2].IP != "192.168.50.3" || len(devs[2].OpenPorts) != 0 {
		t.Errorf("others %+v", devs[1:])
	}
	mu.Lock()
	defer mu.Unlock()
	for _, c := range *calls {
		host, _, _ := net.SplitHostPort(c)
		if !Allowed(s.Prefixes, netip.MustParseAddr(host)) {
			t.Fatalf("dialled outside the network: %s", c)
		}
	}
}

func TestConnectRefusesOutside(t *testing.T) {
	s := &Scanner{Prefixes: mustPrefixes(t, "192.168.50.0/30"), Dial: func(context.Context, string, string) (net.Conn, error) {
		t.Fatal("dial must not be called")
		return nil, nil
	}}
	if _, _, err := s.connect(context.Background(), netip.MustParseAddr("192.168.60.1"), 80, time.Millisecond); !errors.Is(err, ErrOutside) {
		t.Fatal("expected ErrOutside")
	}
}

type fakeServer struct {
	priv    ed25519.PrivateKey
	pub     ed25519.PublicKey
	cidrs   []string
	agentID string
	reports []Report
	tamper  bool
	expired bool
	revoked bool
	mu      sync.Mutex
}

func newFakeServer(t *testing.T) (*fakeServer, *httptest.Server) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	f := &fakeServer{priv: priv, pub: pub, cidrs: []string{"192.168.50.0/29"}, agentID: "agt_1"}
	mux := http.NewServeMux()
	code := "hirz_agt_enroll_" + strings.Repeat("a", 43)
	token := "hirz_agt_" + strings.Repeat("t", 43)
	mux.HandleFunc("POST /api/agent/v1/enroll", func(w http.ResponseWriter, r *http.Request) {
		var b map[string]string
		_ = json.NewDecoder(r.Body).Decode(&b)
		if b["code"] != code {
			w.WriteHeader(401)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"agentId": f.agentID, "token": token,
			"signingKey": base64.RawURLEncoding.EncodeToString(f.pub)})
	})
	auth := func(w http.ResponseWriter, r *http.Request) bool {
		if f.revoked || r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(401)
			_, _ = io.WriteString(w, `{"code":"unauthenticated"}`)
			return false
		}
		return true
	}
	mux.HandleFunc("GET /api/agent/v1/config", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		exp := time.Now().Add(time.Hour).UnixMilli()
		if f.expired {
			exp = time.Now().Add(-time.Minute).UnixMilli()
		}
		p, _ := json.Marshal(Config{AgentID: f.agentID, NetworkID: "net_1", CIDRs: f.cidrs, Ports: []int{22, 80},
			ScanIntervalMinutes: 60, IssuedAt: time.Now().UnixMilli(), ExpiresAt: exp})
		sig := ed25519.Sign(f.priv, p)
		payload := string(p)
		if f.tamper {
			payload = strings.Replace(payload, "192.168.50.0/29", "192.168.50.0/28", 1)
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"payload": payload, "sig": base64.RawURLEncoding.EncodeToString(sig)})
	})
	mux.HandleFunc("POST /api/agent/v1/report", func(w http.ResponseWriter, r *http.Request) {
		if !auth(w, r) {
			return
		}
		var rep Report
		_ = json.NewDecoder(r.Body).Decode(&rep)
		f.mu.Lock()
		f.reports = append(f.reports, rep)
		f.mu.Unlock()
		_, _ = io.WriteString(w, `{"added":1}`)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return f, srv
}

func testScanner(cfg Config) (*Scanner, error) {
	p, err := CheckCIDRs(cfg.CIDRs)
	if err != nil {
		return nil, err
	}
	dial, _, _ := fakeLAN(map[string][]int{"192.168.50.1": {80}})
	return &Scanner{Prefixes: p, Ports: cfg.Ports, ProbePorts: []int{80}, ProbeTimeout: 10 * time.Millisecond,
		PortTimeout: 10 * time.Millisecond, Concurrency: 4, Dial: dial}, nil
}

func TestEnrollConfigReport(t *testing.T) {
	f, srv := newFakeServer(t)
	ctx := context.Background()
	if _, err := Enroll(ctx, srv.URL, "nope", "linux/amd64", nil); err == nil {
		t.Fatal("bad code accepted")
	}
	if _, err := Enroll(ctx, srv.URL, "hirz_agt_enroll_"+strings.Repeat("b", 43), "linux/amd64", nil); err == nil {
		t.Fatal("refused code accepted")
	}
	st, err := Enroll(ctx, srv.URL, " hirz_agt_enroll_"+strings.Repeat("a", 43)+"\n", "linux/amd64", nil)
	if err != nil || st.AgentID != "agt_1" {
		t.Fatalf("enroll: %v %+v", err, st)
	}
	path := filepath.Join(t.TempDir(), "sub", "agent.json")
	if err := SaveState(path, st); err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o600 {
		t.Fatalf("state mode %v", fi.Mode().Perm())
	}
	st2, err := LoadState(path)
	if err != nil || st2 != st {
		t.Fatalf("load: %v", err)
	}

	r := &Runner{Client: &Client{Server: srv.URL, Token: st.Token}, State: st, NewScanner: testScanner}
	next, err := r.Once(ctx)
	if err != nil || next != time.Hour {
		t.Fatalf("once: %v %v", err, next)
	}
	if len(f.reports) != 1 || len(f.reports[0].Devices) != 1 || f.reports[0].Devices[0].OpenPorts[0] != 80 {
		t.Fatalf("report %+v", f.reports)
	}

	// Dry run prints instead of sending.
	var out strings.Builder
	r.DryRun, r.Out = true, &out
	if _, err := r.Once(ctx); err != nil || !strings.Contains(out.String(), `"192.168.50.1"`) || len(f.reports) != 1 {
		t.Fatalf("dry run: %v %s", err, out.String())
	}
	r.DryRun = false

	// A tampered, expired or over-wide config is refused and nothing is scanned.
	for _, tc := range []func(){
		func() { f.tamper = true },
		func() { f.expired = true },
		func() { f.cidrs = []string{"0.0.0.0/0"} },
		func() { f.agentID = "agt_other" },
	} {
		f.tamper, f.expired, f.cidrs, f.agentID = false, false, []string{"192.168.50.0/29"}, "agt_1"
		tc()
		if _, err := r.Once(ctx); !errors.Is(err, ErrConfig) {
			t.Fatalf("expected ErrConfig, got %v", err)
		}
	}
	f.agentID = "agt_1"
	f.cidrs = []string{}
	if next, err := r.Once(ctx); err != nil || next != time.Hour {
		t.Fatalf("idle: %v", err)
	}
	f.cidrs = []string{"192.168.50.0/29"}

	// A revoked token stops the loop.
	f.revoked = true
	err = r.Loop(ctx, func(context.Context, time.Duration) bool { return true })
	if !errors.Is(err, ErrAuth) {
		t.Fatalf("loop: %v", err)
	}
}

func TestLoopRetriesAndStops(t *testing.T) {
	_, srv := newFakeServer(t)
	st := State{Server: srv.URL, AgentID: "agt_1", Token: "wrong", SigningKey: "x"}
	r := &Runner{Client: &Client{Server: "http://127.0.0.1:1"}, State: st, Log: io.Discard}
	n := 0
	err := r.Loop(context.Background(), func(_ context.Context, d time.Duration) bool {
		n++
		if d != 5*time.Minute {
			t.Errorf("retry after %v", d)
		}
		return n < 2
	})
	if n != 2 || err != nil {
		t.Fatalf("n=%d err=%v", n, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if Sleep(ctx, time.Hour) {
		t.Error("Sleep ignored cancellation")
	}
	if !Sleep(context.Background(), time.Millisecond) {
		t.Error("Sleep failed")
	}
}

func TestCheckServerAndStatePath(t *testing.T) {
	if _, err := CheckServer("http://hirz.lan", false); err == nil {
		t.Error("plain http accepted")
	}
	if s, err := CheckServer("http://hirz.lan:8080/", true); err != nil || s != "http://hirz.lan:8080" {
		t.Errorf("%q %v", s, err)
	}
	if _, err := CheckServer("ftp://x", true); err == nil {
		t.Error("ftp accepted")
	}
	env := map[string]string{"HOME": "/home/u"}
	get := func(k string) string { return env[k] }
	if p, _ := StatePath(get); p != "/home/u/.config/hirz-agent/agent.json" {
		t.Error(p)
	}
	env["XDG_CONFIG_HOME"] = "/x"
	if p, _ := StatePath(get); p != "/x/hirz-agent/agent.json" {
		t.Error(p)
	}
	env["HIRZ_AGENT_STATE"] = "/s.json"
	if p, _ := StatePath(get); p != "/s.json" {
		t.Error(p)
	}
	if _, err := StatePath(func(string) string { return "" }); err == nil {
		t.Error("no home accepted")
	}
	dir := t.TempDir()
	if _, err := LoadState(filepath.Join(dir, "missing.json")); err == nil {
		t.Error("missing state loaded")
	}
	_ = os.WriteFile(filepath.Join(dir, "bad.json"), []byte("{}"), 0o600)
	if _, err := LoadState(filepath.Join(dir, "bad.json")); err == nil {
		t.Error("empty state loaded")
	}
}

func TestVerifyConfigRejectsBadInput(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	key := base64.RawURLEncoding.EncodeToString(pub)
	sign := func(c Config) (string, string) {
		p, _ := json.Marshal(c)
		return string(p), base64.RawURLEncoding.EncodeToString(ed25519.Sign(priv, p))
	}
	future := time.Now().Add(time.Hour).UnixMilli()
	p, s := sign(Config{AgentID: "a", Ports: []int{0}, ExpiresAt: future})
	if _, err := VerifyConfig(key, "a", p, s, time.Now()); !errors.Is(err, ErrConfig) {
		t.Error("port 0 accepted")
	}
	if _, err := VerifyConfig("bad", "a", p, s, time.Now()); !errors.Is(err, ErrConfig) {
		t.Error("bad key accepted")
	}
	p, s = sign(Config{AgentID: "a", Ports: []int{22}, ExpiresAt: future})
	if _, err := VerifyConfig(key, "a", p, s, time.Now()); err != nil {
		t.Error(err)
	}
	if _, err := VerifyConfig(key, "a", p, "!!", time.Now()); !errors.Is(err, ErrConfig) {
		t.Error("bad sig accepted")
	}
}

// The fixture was signed by the server's own code (libsodium, packages/crypto agentSigningKeyPair).
func TestVerifiesServerSignedFixture(t *testing.T) {
	b, err := os.ReadFile("testdata/server-signed-config.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ SigningKey, Payload, Sig string }
	_ = json.Unmarshal(b, &f)
	cfg, err := VerifyConfig(f.SigningKey, "agt_fixture", f.Payload, f.Sig, time.UnixMilli(1764460800000))
	if err != nil || cfg.CIDRs[0] != "192.168.77.0/24" || len(cfg.Ports) != 3 {
		t.Fatalf("%v %+v", err, cfg)
	}
	if _, err := VerifyConfig(f.SigningKey, "agt_fixture", strings.Replace(f.Payload, "77", "78", 1), f.Sig, time.UnixMilli(1764460800000)); err == nil {
		t.Fatal("tampered fixture accepted")
	}
}
