package agent

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Router facts from the gateway's UPnP IGD (read-only: no mapping is ever changed).
type Router struct {
	IP           string        `json:"ip"`
	UPnP         bool          `json:"upnp"`
	Manufacturer string        `json:"manufacturer,omitempty"`
	Model        string        `json:"model,omitempty"`
	Name         string        `json:"name,omitempty"`
	ExternalIP   string        `json:"externalIp,omitempty"`
	Mappings     []PortMapping `json:"mappings"`
}

// PortMapping is one GetGenericPortMappingEntry result.
type PortMapping struct {
	Protocol       string `json:"protocol"`
	ExternalPort   int    `json:"externalPort"`
	InternalClient string `json:"internalClient"`
	InternalPort   int    `json:"internalPort"`
	Description    string `json:"description"`
	Enabled        bool   `json:"enabled"`
}

type igdDevice struct {
	Manufacturer string       `xml:"manufacturer"`
	ModelName    string       `xml:"modelName"`
	FriendlyName string       `xml:"friendlyName"`
	Services     []igdService `xml:"serviceList>service"`
	Devices      []igdDevice  `xml:"deviceList>device"`
}
type igdService struct {
	ServiceType string `xml:"serviceType"`
	ControlURL  string `xml:"controlURL"`
}

// IGD talks to one gateway. Allowed guards every URL host (must be inside the registered prefixes).
type IGD struct {
	HTTP    *http.Client
	Allowed func(netip.Addr) bool
}

var errNotAllowed = errors.New("igd host outside the registered networks")

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n]
	}
	return s
}

func (g IGD) client() *http.Client {
	if g.HTTP != nil {
		return g.HTTP
	}
	return &http.Client{
		Timeout:       3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (g IGD) check(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" {
		return nil, errNotAllowed
	}
	a, err := netip.ParseAddr(u.Hostname())
	if err != nil || g.Allowed == nil || !g.Allowed(a) {
		return nil, errNotAllowed
	}
	return u, nil
}

func (g IGD) get(ctx context.Context, raw string) ([]byte, error) {
	if _, err := g.check(raw); err != nil {
		return nil, err
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	res, err := g.client().Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("http %d", res.StatusCode)
	}
	return io.ReadAll(io.LimitReader(res.Body, 256<<10))
}

func findWAN(d igdDevice) (string, string) {
	for _, s := range d.Services {
		if strings.Contains(s.ServiceType, "WANIPConnection") || strings.Contains(s.ServiceType, "WANPPPConnection") {
			return s.ServiceType, s.ControlURL
		}
	}
	for _, c := range d.Devices {
		if t, u := findWAN(c); u != "" {
			return t, u
		}
	}
	return "", ""
}

// Inspect reads the IGD description at location and lists port mappings (up to 64).
func (g IGD) Inspect(ctx context.Context, location string) (Router, error) {
	loc, err := g.check(location)
	if err != nil {
		return Router{}, err
	}
	body, err := g.get(ctx, location)
	if err != nil {
		return Router{}, err
	}
	var root struct {
		Device igdDevice `xml:"device"`
	}
	if err := xml.Unmarshal(body, &root); err != nil {
		return Router{}, err
	}
	r := Router{
		IP:           loc.Hostname(),
		UPnP:         true,
		Manufacturer: clip(root.Device.Manufacturer, 120),
		Model:        clip(root.Device.ModelName, 120),
		Name:         clip(root.Device.FriendlyName, 120),
		Mappings:     []PortMapping{},
	}
	stype, ctrl := findWAN(root.Device)
	if ctrl == "" {
		return r, nil
	}
	cu, err := loc.Parse(ctrl)
	if err != nil {
		return r, nil
	}
	if ip, err := g.externalIP(ctx, cu.String(), stype); err == nil {
		r.ExternalIP = ip
	}
	for i := 0; i < 64; i++ {
		m, err := g.mapping(ctx, cu.String(), stype, i)
		if err != nil {
			break
		}
		r.Mappings = append(r.Mappings, m)
	}
	return r, nil
}

// soap calls one read-only action on the WAN service. Only Get* actions are ever sent.
func (g IGD) soap(ctx context.Context, control, stype, action, args string) ([]byte, error) {
	if !strings.HasPrefix(action, "Get") {
		return nil, errors.New("only read-only IGD actions")
	}
	if _, err := g.check(control); err != nil {
		return nil, err
	}
	body := `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>` +
		`<u:` + action + ` xmlns:u="` + stype + `">` + args + `</u:` + action + `></s:Body></s:Envelope>`
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, control, bytes.NewBufferString(body))
	req.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	req.Header.Set("SOAPAction", `"`+stype+`#`+action+`"`)
	res, err := g.client().Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("soap %d", res.StatusCode)
	}
	return data, nil
}

// externalIP asks the gateway for its WAN address (GetExternalIPAddress).
func (g IGD) externalIP(ctx context.Context, control, stype string) (string, error) {
	data, err := g.soap(ctx, control, stype, "GetExternalIPAddress", "")
	if err != nil {
		return "", err
	}
	var env struct {
		Body struct {
			Resp struct {
				IP string `xml:"NewExternalIPAddress"`
			} `xml:",any"`
		} `xml:"Body"`
	}
	if err := xml.Unmarshal(data, &env); err != nil {
		return "", err
	}
	a, err := netip.ParseAddr(strings.TrimSpace(env.Body.Resp.IP))
	if err != nil || !a.Is4() && !a.Is6() || a.IsUnspecified() {
		return "", errors.New("bad external ip")
	}
	return a.String(), nil
}

func (g IGD) mapping(ctx context.Context, control, stype string, index int) (PortMapping, error) {
	data, err := g.soap(ctx, control, stype, "GetGenericPortMappingEntry",
		`<NewPortMappingIndex>`+strconv.Itoa(index)+`</NewPortMappingIndex>`)
	if err != nil {
		return PortMapping{}, err
	}
	var env struct {
		Body struct {
			Resp struct {
				Protocol       string `xml:"NewProtocol"`
				ExternalPort   int    `xml:"NewExternalPort"`
				InternalClient string `xml:"NewInternalClient"`
				InternalPort   int    `xml:"NewInternalPort"`
				Description    string `xml:"NewPortMappingDescription"`
				Enabled        string `xml:"NewEnabled"`
			} `xml:",any"`
		} `xml:"Body"`
	}
	if err := xml.Unmarshal(data, &env); err != nil {
		return PortMapping{}, err
	}
	p := env.Body.Resp
	if p.ExternalPort <= 0 || p.ExternalPort > 65535 {
		return PortMapping{}, errors.New("bad mapping")
	}
	return PortMapping{
		Protocol:       strings.ToUpper(clip(p.Protocol, 3)),
		ExternalPort:   p.ExternalPort,
		InternalClient: clip(p.InternalClient, 45),
		InternalPort:   p.InternalPort,
		Description:    clip(p.Description, 120),
		Enabled:        p.Enabled == "1" || strings.EqualFold(p.Enabled, "true"),
	}, nil
}
