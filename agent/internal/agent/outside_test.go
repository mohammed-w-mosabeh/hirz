package agent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const testOutsideCode = "hirz_out_net_abc123.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

func TestOutsideValidate(t *testing.T) {
	now := time.Now()
	ok := OutsideTask{Target: "81.2.69.160", Ports: []int{22, 80}, ExpiresAt: now.Add(time.Minute).UnixMilli()}
	if _, err := ok.Validate(now); err != nil {
		t.Fatal(err)
	}
	bad := []OutsideTask{
		{Target: "192.168.1.1", Ports: []int{22}, ExpiresAt: ok.ExpiresAt},
		{Target: "100.64.1.1", Ports: []int{22}, ExpiresAt: ok.ExpiresAt},
		{Target: "203.0.113.5", Ports: []int{22}, ExpiresAt: ok.ExpiresAt},
		{Target: "2001:db8::1", Ports: []int{22}, ExpiresAt: ok.ExpiresAt},
		{Target: "example.com", Ports: []int{22}, ExpiresAt: ok.ExpiresAt},
		{Target: "81.2.69.160", Ports: []int{22, 12345}, ExpiresAt: ok.ExpiresAt},
		{Target: "81.2.69.160", Ports: []int{}, ExpiresAt: ok.ExpiresAt},
		{Target: "81.2.69.160", Ports: []int{22}, ExpiresAt: now.Add(-time.Second).UnixMilli()},
	}
	for _, b := range bad {
		if _, err := b.Validate(now); err == nil {
			t.Errorf("accepted %+v", b)
		}
	}
}

func TestOutsideFlow(t *testing.T) {
	var got []int
	var codes []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Code      string `json:"code"`
			OpenPorts []int  `json:"openPorts"`
		}
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &body)
		codes = append(codes, body.Code)
		if r.Header.Get("Authorization") != "" {
			t.Error("code sent as a bearer token")
		}
		if r.URL.Path == "/api/agent/v1/outside/task" {
			_ = json.NewEncoder(w).Encode(OutsideTask{NetworkID: "net_abc123", Target: "81.2.69.160", Ports: []int{22, 80, 443},
				ExpiresAt: time.Now().Add(time.Minute).UnixMilli()})
			return
		}
		got = body.OpenPorts
		w.WriteHeader(200)
	}))
	defer srv.Close()
	// OutsideProbe dials ports concurrently: guard the record of dialled addresses.
	var mu sync.Mutex
	var dialled []string
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		mu.Lock()
		dialled = append(dialled, addr)
		mu.Unlock()
		if addr == "81.2.69.160:22" {
			a, b := net.Pipe()
			go b.Close()
			return a, nil
		}
		return nil, errors.New("refused")
	}
	if _, err := Outside(context.Background(), srv.URL, testOutsideCode, nil, dial, func(OutsideTask) bool { return false }); err == nil {
		t.Fatal("ran without confirmation")
	}
	if len(dialled) != 0 {
		t.Fatal("dialled before confirmation")
	}
	open, err := Outside(context.Background(), srv.URL, testOutsideCode, nil, dial, func(OutsideTask) bool { return true })
	if err != nil || len(open) != 1 || open[0] != 22 || len(got) != 1 || got[0] != 22 {
		t.Fatalf("open=%v got=%v err=%v", open, got, err)
	}
	for _, d := range dialled {
		if !strings.HasPrefix(d, "81.2.69.160:") {
			t.Errorf("dialled %s", d)
		}
	}
	if len(codes) != 3 || codes[2] != testOutsideCode {
		t.Errorf("codes %q", codes)
	}
	if _, err := Outside(context.Background(), srv.URL, "hirz_agt_x", nil, dial, func(OutsideTask) bool { return true }); err == nil {
		t.Error("bad code accepted")
	}
}
