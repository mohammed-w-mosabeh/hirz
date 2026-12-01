package agent

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Version is set at build time (-ldflags "-X …agent.Version=…").
var Version = "0.1.0-dev"

var enrollCodeRE = regexp.MustCompile(`^hirz_agt_enroll_[A-Za-z0-9_-]{43}$`)

// Config is the signed scan instruction from the server (ADR 0024).
type Config struct {
	AgentID             string   `json:"agentId"`
	NetworkID           string   `json:"networkId"`
	CIDRs               []string `json:"cidrs"`
	Ports               []int    `json:"ports"`
	ScanIntervalMinutes int      `json:"scanIntervalMinutes"`
	IssuedAt            int64    `json:"issuedAt"`
	ExpiresAt           int64    `json:"expiresAt"`
}

// Report is what the agent sends after a scan.
type Report struct {
	NetworkID  string   `json:"networkId"`
	StartedAt  int64    `json:"startedAt"`
	FinishedAt int64    `json:"finishedAt"`
	Version    string   `json:"version"`
	Devices    []Device `json:"devices"`
	Router     *Router  `json:"router,omitempty"`
	DNSServers []string `json:"dnsServers,omitempty"`
	Wifi       *Wifi    `json:"wifi,omitempty"`
}

// Client talks to one Hirz server.
type Client struct {
	Server string
	Token  string
	HTTP   *http.Client
	Now    func() time.Time
}

// ErrAuth means the server refused the token (revoked agent): re-enrol.
var ErrAuth = errors.New("the server refused this agent's token (revoked?): enrol again")

// CheckServer allows https, and http only when explicitly permitted.
func CheckServer(raw string, allowHTTP bool) (string, error) {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return "", fmt.Errorf("invalid server URL %q", raw)
	}
	if u.Scheme == "http" && !allowHTTP {
		return "", errors.New("refusing plain http: use https, or --allow-http on a trusted LAN")
	}
	return u.Scheme + "://" + u.Host + u.Path, nil
}

func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Server+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "hirz-agent/"+Version)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return fmt.Errorf("server unreachable: %w", err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode == http.StatusUnauthorized {
		return ErrAuth
	}
	if res.StatusCode >= 300 {
		var p struct {
			Code   string `json:"code"`
			Detail string `json:"detail"`
		}
		_ = json.Unmarshal(data, &p)
		if p.Code == "" {
			p.Code = res.Status
		}
		if p.Detail != "" {
			return fmt.Errorf("server error: %s (%s)", p.Code, p.Detail)
		}
		return fmt.Errorf("server error: %s", p.Code)
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

// Enroll exchanges a one-time code for the agent token and the config-signing key.
func Enroll(ctx context.Context, server, code, platform string, hc *http.Client) (State, error) {
	code = strings.TrimSpace(code)
	if !enrollCodeRE.MatchString(code) {
		return State{}, errors.New("that is not a Hirz agent enrolment code")
	}
	c := &Client{Server: server, HTTP: hc}
	var r struct {
		AgentID    string `json:"agentId"`
		Token      string `json:"token"`
		SigningKey string `json:"signingKey"`
	}
	err := c.do(ctx, http.MethodPost, "/api/agent/v1/enroll",
		map[string]string{"code": code, "version": Version, "platform": platform}, &r)
	if errors.Is(err, ErrAuth) {
		return State{}, errors.New("the code was refused: it may be used or expired (30 minutes)")
	}
	if err != nil {
		return State{}, err
	}
	if k, e := base64.RawURLEncoding.DecodeString(r.SigningKey); e != nil || len(k) != ed25519.PublicKeySize {
		return State{}, errors.New("server sent an invalid signing key")
	}
	return State{Server: server, AgentID: r.AgentID, Token: r.Token, SigningKey: r.SigningKey}, nil
}

// ErrConfig means the config failed verification; the agent must not scan.
var ErrConfig = errors.New("config rejected")

// VerifyConfig checks the signature, the agent id, expiry and every CIDR.
func VerifyConfig(signingKey, agentID, payload, sig string, now time.Time) (Config, error) {
	var cfg Config
	key, err := base64.RawURLEncoding.DecodeString(signingKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return cfg, fmt.Errorf("%w: bad signing key", ErrConfig)
	}
	s, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || !ed25519.Verify(ed25519.PublicKey(key), []byte(payload), s) {
		return cfg, fmt.Errorf("%w: bad signature", ErrConfig)
	}
	if err := json.Unmarshal([]byte(payload), &cfg); err != nil {
		return cfg, fmt.Errorf("%w: bad payload", ErrConfig)
	}
	if cfg.AgentID != agentID {
		return cfg, fmt.Errorf("%w: issued for another agent", ErrConfig)
	}
	if now.UnixMilli() > cfg.ExpiresAt {
		return cfg, fmt.Errorf("%w: expired", ErrConfig)
	}
	if _, err := CheckCIDRs(cfg.CIDRs); err != nil {
		return cfg, fmt.Errorf("%w: %v", ErrConfig, err)
	}
	for _, p := range cfg.Ports {
		if p < 1 || p > 65535 {
			return cfg, fmt.Errorf("%w: bad port", ErrConfig)
		}
	}
	if len(cfg.Ports) > 200 {
		return cfg, fmt.Errorf("%w: too many ports", ErrConfig)
	}
	return cfg, nil
}

// FetchConfig downloads and verifies the signed config.
func (c *Client) FetchConfig(ctx context.Context, st State) (Config, error) {
	var r struct {
		Payload string `json:"payload"`
		Sig     string `json:"sig"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/agent/v1/config", nil, &r); err != nil {
		return Config{}, err
	}
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	return VerifyConfig(st.SigningKey, st.AgentID, r.Payload, r.Sig, now())
}

// SendReport posts a scan result.
func (c *Client) SendReport(ctx context.Context, r Report) error {
	return c.do(ctx, http.MethodPost, "/api/agent/v1/report", r, nil)
}
