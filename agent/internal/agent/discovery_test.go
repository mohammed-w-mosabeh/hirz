package agent

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"
)

// dnsAnswer builds an mDNS response with one A record per (name, ip), using a compression pointer.
func dnsAnswer(recs map[string]string) []byte {
	b := make([]byte, 12)
	binary.BigEndian.PutUint16(b[2:], 0x8400)
	binary.BigEndian.PutUint16(b[6:], uint16(len(recs)))
	for name, ip := range recs {
		start := len(b)
		for _, l := range strings.Split(name, ".") {
			b = append(b, byte(len(l)))
			b = append(b, l...)
		}
		b = append(b, 0)
		b = append(b, 0, typeA, 0, 1, 0, 0, 0, 120, 0, 4)
		a := netip.MustParseAddr(ip).As4()
		b = append(b, a[:]...)
		_ = start
	}
	// A pointer-named AAAA record that refers back to the first name.
	b = append(b, 0xc0, 12, 0, typeAAAA, 0, 1, 0, 0, 0, 120, 0, 16)
	a6 := netip.MustParseAddr("fd00::5").As16()
	b = append(b, a6[:]...)
	binary.BigEndian.PutUint16(b[6:], uint16(len(recs)+1))
	return b
}

func TestDNSCodec(t *testing.T) {
	q := BuildQuery([]string{"_http._tcp.local"})
	if binary.BigEndian.Uint16(q[4:]) != 1 || !strings.Contains(string(q), "_http") {
		t.Fatal("query")
	}
	recs, err := ParseAnswers(dnsAnswer(map[string]string{"printer.local": "192.168.50.7"}))
	if err != nil || len(recs) != 2 || recs[0].Name != "printer.local" || recs[0].Addr.String() != "192.168.50.7" ||
		recs[1].Name != "printer.local" || !recs[1].Addr.Is6() {
		t.Fatalf("%v %+v", err, recs)
	}
	for _, bad := range [][]byte{nil, make([]byte, 5), append(make([]byte, 12), 0xc0)} {
		if _, err := ParseAnswers(append(bad[:0:0], bad...)); err == nil && len(bad) < 12 {
			t.Error("short message accepted")
		}
	}
	loop := make([]byte, 12)
	binary.BigEndian.PutUint16(loop[6:], 1)
	loop = append(loop, 0xc0, 12) // a pointer to itself
	if _, err := ParseAnswers(loop); err == nil {
		t.Error("pointer loop accepted")
	}
}

type pkt struct {
	from string
	data []byte
}

type fakePC struct {
	mu      sync.Mutex
	in      []pkt
	written []string
}

func (f *fakePC) WriteTo(b []byte, addr net.Addr) (int, error) {
	f.mu.Lock()
	f.written = append(f.written, addr.String())
	f.mu.Unlock()
	return len(b), nil
}
func (f *fakePC) ReadFrom(b []byte) (int, net.Addr, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.in) == 0 {
		return 0, nil, errors.New("timeout")
	}
	p := f.in[0]
	f.in = f.in[1:]
	return copy(b, p.data), &net.UDPAddr{IP: net.ParseIP(p.from), Port: 5353}, nil
}
func (f *fakePC) SetReadDeadline(time.Time) error { return nil }
func (f *fakePC) Close() error                    { return nil }

func TestMDNSAndSSDPIgnoreOutsiders(t *testing.T) {
	allowed := mustPrefixes(t, "192.168.50.0/24")
	pc := &fakePC{in: []pkt{
		{"192.168.50.7", dnsAnswer(map[string]string{"printer.local": "192.168.50.7"})},
		{"192.168.99.9", dnsAnswer(map[string]string{"outsider.local": "192.168.99.9"})},
	}}
	got := DiscoverMDNS(context.Background(), pc, allowed, time.Second)
	if len(got) != 1 || got[netip.MustParseAddr("192.168.50.7")] != "printer.local" {
		t.Fatalf("%v", got)
	}
	if pc.written[0] != "224.0.0.251:5353" {
		t.Error(pc.written)
	}
	igd := "HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\nLOCATION: http://192.168.50.1:5000/desc.xml\r\nSERVER: Linux UPnP/1.0 Router/1\r\nUSN: uuid:x::urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n"
	pc2 := &fakePC{in: []pkt{{"192.168.50.1", []byte(igd)}, {"192.168.99.1", []byte(igd)}, {"192.168.50.2", []byte("garbage")}}}
	reps := DiscoverSSDP(context.Background(), pc2, allowed, time.Second)
	if len(reps) != 1 || !reps[0].IsIGD() || reps[0].Server != "Linux UPnP/1.0 Router/1" || reps[0].Addr.String() != "192.168.50.1" {
		t.Fatalf("%+v", reps)
	}
	if pc2.written[0] != "239.255.255.250:1900" {
		t.Error(pc2.written)
	}
}

const igdXML = `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<friendlyName>Home Router</friendlyName><manufacturer>ExampleNet</manufacturer><modelName>XR-100</modelName>
<deviceList><device><deviceList><device><serviceList><service>
<serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL>
</service></serviceList></device></deviceList></device></deviceList></device></root>`

func soapEntry(ext int, client string) string {
	return `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>` +
		`<u:GetGenericPortMappingEntryResponse xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">` +
		`<NewRemoteHost></NewRemoteHost><NewExternalPort>` + itoa(ext) + `</NewExternalPort><NewProtocol>tcp</NewProtocol>` +
		`<NewInternalPort>22</NewInternalPort><NewInternalClient>` + client + `</NewInternalClient><NewEnabled>1</NewEnabled>` +
		`<NewPortMappingDescription>ssh</NewPortMappingDescription></u:GetGenericPortMappingEntryResponse></s:Body></s:Envelope>`
}

// igdServer serves the description and two mappings; the client reaches it as 192.168.50.1:5000.
func igdServer(t *testing.T) *http.Client {
	var soapCalls int
	mux := http.NewServeMux()
	mux.HandleFunc("/desc.xml", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, igdXML) })
	mux.HandleFunc("/ctl/IPConn", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		action := r.Header.Get("SOAPAction")
		if action == `"urn:schemas-upnp-org:service:WANIPConnection:1#GetExternalIPAddress"` {
			_, _ = io.WriteString(w, `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>`+
				`<u:GetExternalIPAddressResponse xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">`+
				`<NewExternalIPAddress>203.0.113.7</NewExternalIPAddress></u:GetExternalIPAddressResponse></s:Body></s:Envelope>`)
			return
		}
		if !strings.Contains(action, "GetGenericPortMappingEntry") || strings.Contains(string(body), "Add") {
			t.Errorf("unexpected SOAP call %s", action)
		}
		soapCalls++
		switch {
		case strings.Contains(string(body), ">0<"):
			_, _ = io.WriteString(w, soapEntry(2222, "192.168.50.20"))
		case strings.Contains(string(body), ">1<"):
			_, _ = io.WriteString(w, soapEntry(8080, "192.168.50.30"))
		default:
			w.WriteHeader(500)
		}
	})
	mux.HandleFunc("/redirect", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://8.8.8.8/", http.StatusFound)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	d := &net.Dialer{}
	return &http.Client{
		Timeout:       2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if addr != "192.168.50.1:5000" {
				t.Errorf("dialled %s", addr)
				return nil, errors.New("blocked")
			}
			return d.DialContext(ctx, network, srv.Listener.Addr().String())
		}},
	}
}

func TestIGDAndRouter(t *testing.T) {
	hc := igdServer(t)
	allowed := mustPrefixes(t, "192.168.50.0/24")
	s := &Scanner{
		Prefixes: allowed, HTTP: hc,
		Gateway: func() (netip.Addr, bool) { return netip.MustParseAddr("192.168.50.1"), true },
	}
	r := s.router(context.Background(), []SSDPReply{{
		Addr: netip.MustParseAddr("192.168.50.1"), ST: "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
		Location: "http://192.168.50.1:5000/desc.xml",
	}})
	if r == nil || !r.UPnP || r.Manufacturer != "ExampleNet" || r.Model != "XR-100" || len(r.Mappings) != 2 || r.ExternalIP != "203.0.113.7" {
		t.Fatalf("%+v", r)
	}
	if m := r.Mappings[0]; m.Protocol != "TCP" || m.ExternalPort != 2222 || m.InternalClient != "192.168.50.20" || !m.Enabled {
		t.Errorf("%+v", m)
	}
	// Locations outside the prefixes, other schemes and redirects are refused.
	g := IGD{HTTP: hc, Allowed: func(a netip.Addr) bool { return Allowed(allowed, a) }}
	for _, loc := range []string{"http://192.168.99.1/desc.xml", "https://192.168.50.1/desc.xml", "file:///etc/passwd"} {
		if _, err := g.Inspect(context.Background(), loc); err == nil {
			t.Errorf("%s accepted", loc)
		}
	}
	if _, err := g.Inspect(context.Background(), "http://192.168.50.1:5000/redirect"); err == nil {
		t.Error("redirect followed")
	}
	// Gateway outside the prefixes: no router facts; no UPnP reply: router without UPnP.
	s.Gateway = func() (netip.Addr, bool) { return netip.MustParseAddr("192.168.99.1"), true }
	if s.router(context.Background(), nil) != nil {
		t.Error("router outside prefixes")
	}
	s.Gateway = func() (netip.Addr, bool) { return netip.MustParseAddr("192.168.50.1"), true }
	if r := s.router(context.Background(), nil); r == nil || r.UPnP {
		t.Errorf("%+v", r)
	}
}

func TestRouteAndResolv(t *testing.T) {
	route := "Iface\tDestination\tGateway \tFlags\nwlan0\t0032A8C0\t00000000\t0001\nwlan0\t00000000\t0132A8C0\t0003\n"
	gw, ok := ParseRoute(strings.NewReader(route))
	if !ok || gw.String() != "192.168.50.1" {
		t.Fatalf("%v %v", gw, ok)
	}
	if _, ok := ParseRoute(strings.NewReader("Iface\tDestination\tGateway\n")); ok {
		t.Error("no default route")
	}
	got := ParseResolvConf(strings.NewReader("# x\nnameserver 192.168.50.1\nnameserver bad\nsearch lan\nnameserver 1.1.1.1\n"))
	if len(got) != 2 || got[1] != "1.1.1.1" {
		t.Error(got)
	}
}

func TestScanWithMulticast(t *testing.T) {
	dial, _, _ := fakeLAN(map[string][]int{"192.168.50.1": {80}})
	n := 0
	s := &Scanner{
		Prefixes: mustPrefixes(t, "192.168.50.0/29"), Ports: []int{80}, ProbePorts: []int{80},
		ProbeTimeout: 10 * time.Millisecond, PortTimeout: 10 * time.Millisecond, Concurrency: 8, Dial: dial,
		ListenUDP: func() (PacketConn, error) {
			n++
			if n == 1 {
				return &fakePC{in: []pkt{{"192.168.50.6", dnsAnswer(map[string]string{"tv.local": "192.168.50.6"})}}}, nil
			}
			return &fakePC{}, nil
		},
		DNSServers:  func() []string { return []string{"192.168.50.1"} },
		DiscoverFor: 50 * time.Millisecond,
	}
	res, err := s.Scan(context.Background())
	if err != nil || len(res.Devices) != 2 || res.Devices[1].Hostname != "tv.local" || res.DNSServers[0] != "192.168.50.1" {
		t.Fatalf("%v %+v", err, res)
	}
}

func TestNmcliWifi(t *testing.T) {
	out := "no:Neighbour:WPA2\nyes:Home\\:5G:WPA2 WPA3\nno::\n"
	w, ok := ParseNmcliWifi(out)
	if !ok || w.SSID != "Home:5G" || w.Security != "wpa3" {
		t.Fatalf("got %+v %v", w, ok)
	}
	if _, ok := ParseNmcliWifi("no:Other:WPA2\n"); ok {
		t.Fatal("inactive network must not be reported")
	}
	cases := map[string]string{"WPA2": "wpa2", "WPA1": "wpa", "WEP": "wep", "": "open", "--": "open", "WPA2 802.1X": "wpa2", "???": "unknown"}
	for in, want := range cases {
		if got := ClassifySecurity(in); got != want {
			t.Errorf("%q: got %s want %s", in, got, want)
		}
	}
}
