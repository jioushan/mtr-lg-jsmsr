import React, { useState, useCallback, useEffect, useRef } from "react";
import "./App.css";
import ThemeToggle from "./components/ThemeToggle.tsx";

declare const __COMMIT_HASH__: string;

type QueryType = 'mtr' | 'ping' | 'traceroute' | 'bgp';

interface TracerouteHop {
  hopNum: number;
  ip: string;
  asn: string;
  location: string;
  hostname: string;
  rtt: string;
}

interface NodeInfo {
  id: string;
  name: string;
  tags: string[];
  interfaces: { name: string; description: string }[];
  connectedAt: string;
  lastPing: string;
  status: "online" | "offline";
}

// CF Worker API base URL
const API_BASE = 'https://api.lg.jsmsr.eu.org';

// Cloudflare Turnstile sitekey
const TURNSTILE_SITEKEY = '0x4AAAAAACFaKo3lo6IvkSNE';

const QUERY_LABELS: Record<QueryType, string> = {
  mtr: 'MTR Trace',
  ping: 'Ping Test',
  traceroute: 'Traceroute',
  bgp: 'BGP Route Lookup',
};

// 样式常量
const glassStyle = {
  background: 'var(--bg-glass)',
  backdropFilter: 'blur(20px)',
  WebkitBackdropFilter: 'blur(20px)',
  border: '1px solid var(--bg-glass-border)',
  boxShadow: 'var(--shadow-primary) 0 8px 32px',
} as const;

const inputStyle = {
  background: 'var(--bg-tertiary)',
  color: 'var(--text-primary)',
  boxShadow: 'var(--shadow-secondary) 0 4px 16px inset',
} as const;

const cardStyle = {
  background: 'var(--bg-tertiary)',
  border: '1px solid var(--border-primary)',
  boxShadow: 'var(--shadow-secondary) 0 2px 8px',
} as const;

const preBoxStyle = {
  background: 'var(--bg-tertiary)',
  boxShadow: 'var(--shadow-secondary) 0 4px 16px inset',
} as const;

function formatNexttraceResult(rawResult: unknown): { lines: string[]; hops: TracerouteHop[] } {
  const lines: string[] = [];
  const hops: TracerouteHop[] = [];

  try {
    let resultStr = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);
    resultStr = resultStr.replace(/\x1b\[[0-9;]*m/g, '');

    const jsonMatch = resultStr.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { lines: resultStr.split('\n').filter(line => line.trim()), hops: [] };
    }

    const jsonData = JSON.parse(jsonMatch[0]);

    if (!jsonData.Hops || !Array.isArray(jsonData.Hops)) {
      lines.push(JSON.stringify(jsonData, null, 2));
      return { lines, hops };
    }

    jsonData.Hops.forEach((hopGroup: unknown[], index: number) => {
      if (!Array.isArray(hopGroup) || hopGroup.length === 0) return;

      const hop = hopGroup[0] as Record<string, any>;
      const hopNum = index + 1;
      const ipAddr = hop.Address?.IP || '*';
      const asn = hop.Geo?.asnumber ? `AS${hop.Geo.asnumber}` : '*';

      const locationParts: string[] = [];
      if (hop.Geo?.country) locationParts.push(hop.Geo.country);
      if (hop.Geo?.prov) locationParts.push(hop.Geo.prov);
      if (hop.Geo?.city) locationParts.push(hop.Geo.city);

      const hostname = hop.Hostname || '';

      const rttValues = (hopGroup as Record<string, any>[])
        .filter(h => h.Success && h.RTT)
        .map(h => (h.RTT / 1000000).toFixed(2));

      const rtt = rttValues.length > 0
        ? rttValues.map(v => `${v} ms`).join(' / ')
        : '';

      hops.push({ hopNum, ip: ipAddr, asn, location: locationParts.join(' '), hostname, rtt });

      lines.push(`${hopNum.toString().padEnd(4)}${ipAddr.padEnd(30)}${asn.padEnd(10)}${locationParts.join(' ')}`);

      if (hostname || rtt) {
        const line2 = `    ${hostname}`;
        lines.push(rtt ? `${line2.padEnd(50)}${rtt}` : line2);
      }
    });
  } catch (e) {
    console.error("Parse error:", e);
    if (typeof rawResult === 'string') {
      return { lines: rawResult.split('\n').filter(line => line.trim()), hops: [] };
    }
    lines.push(JSON.stringify(rawResult, null, 2));
  }

  return { lines: lines.length > 0 ? lines : ["No trace data available"], hops };
}

const App: React.FC = () => {
  const [ip, setIp] = useState("");
  const [queryType, setQueryType] = useState<QueryType>('mtr');
  const [result, setResult] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolvedIP, setResolvedIP] = useState("");
  const [tracerouteHops, setTracerouteHops] = useState<TracerouteHop[]>([]);

  // Node selection
  const [nodes, setNodes] = useState<NodeInfo[]>([]);
  const [selectedNode, setSelectedNode] = useState<string>("");
  const [nodesLoading, setNodesLoading] = useState(true);

  // Interface selection (for mtr/traceroute)
  const [selectedInterface, setSelectedInterface] = useState<string>("");

  // Turnstile
  const turnstileTokenRef = useRef<string>("");
  const [verifying, setVerifying] = useState(false);
  const turnstileWidgetId = useRef<string | null>(null);
  const pendingQuery = useRef(false);

  // Fetch available nodes on mount
  useEffect(() => {
    fetchNodes();
    // Initialize Turnstile
    initTurnstile();
  }, []);

  const fetchNodes = async () => {
    try {
      const response = await fetch(`${API_BASE}/api/nodes`);
      const data = await response.json();
      if (data.nodes) {
        setNodes(data.nodes);
        // Auto-select first online node
        const onlineNode = data.nodes.find((n: NodeInfo) => n.status === "online");
        if (onlineNode) {
          setSelectedNode(onlineNode.id);
        }
      }
    } catch (err) {
      console.error("Failed to fetch nodes:", err);
    } finally {
      setNodesLoading(false);
    }
  };

  const initTurnstile = () => {
    const tryRender = () => {
      const ts = (window as any).turnstile;
      if (!ts) {
        setTimeout(tryRender, 200);
        return;
      }
      turnstileWidgetId.current = ts.render('#turnstile-widget', {
        sitekey: TURNSTILE_SITEKEY,
        size: 'compact',
        appearance: 'interaction-only',
        callback: (token: string) => {
          turnstileTokenRef.current = token;
          setVerifying(false);
          if (pendingQuery.current) {
            pendingQuery.current = false;
            doFetchRef.current();
          }
        },
      });
    };
    tryRender();
  };

  const doFetchRef = useRef<() => void>(() => {});

  const getSelectedNodeInfo = useCallback(() => {
    return nodes.find(n => n.id === selectedNode);
  }, [nodes, selectedNode]);

  const doFetch = useCallback(async () => {
    if (ip.trim() === "" || !selectedNode) return;
    setLoading(true);
    setResolvedIP("");
    setTracerouteHops([]);

    try {
      const response = await fetch(`${API_BASE}/api/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-turnstile-response": turnstileTokenRef.current,
        },
        body: JSON.stringify({
          nodeId: selectedNode,
          queryType,
          ip,
          interface: selectedInterface || undefined,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Query failed");
      }

      if (queryType === 'traceroute') {
        if (data.resolved_ip) setResolvedIP(data.resolved_ip);
        if (data.result) {
          const { lines, hops } = formatNexttraceResult(data.result);
          setResult(lines);
          setTracerouteHops(hops);
        } else {
          setResult(["No data received"]);
        }
      } else {
        if (data.result && Array.isArray(data.result)) {
          setResult(data.result);
        } else if (typeof data.result === 'string') {
          setResult(data.result.split('\n'));
        } else {
          setResult(["No data received"]);
        }
      }
    } catch (error) {
      console.error("Fetch error:", error);
      setResult(["Error fetching data: " + (error instanceof Error ? error.message : String(error))]);
    } finally {
      setLoading(false);
    }
  }, [ip, queryType, selectedNode, selectedInterface]);

  useEffect(() => {
    doFetchRef.current = doFetch;
  }, [doFetch]);

  const fetchData = useCallback(() => {
    // Always execute Turnstile to get a fresh token
    pendingQuery.current = true;
    setVerifying(true);
    const ts = (window as any).turnstile;
    if (ts && turnstileWidgetId.current) {
      ts.execute(turnstileWidgetId.current);
    } else {
      // Turnstile not loaded — proceed without token
      pendingQuery.current = false;
      setVerifying(false);
      doFetch();
    }
  }, [doFetch]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      fetchData();
    }
  }, [fetchData]);

  const currentNode = getSelectedNodeInfo();

  return (
    <div
      className="min-h-screen px-3 py-4 sm:px-6 sm:py-6 lg:px-8 transition-all duration-300 flex flex-col"
      style={{ background: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      <div className="flex-1 max-w-7xl mx-auto w-full">
        <div className="flex items-center justify-between mb-4 sm:mb-6">
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold" style={{ color: 'var(--text-accent)' }}>
            LookingGlass
          </h1>
          <ThemeToggle />
        </div>

        <div className="flex flex-col xl:grid xl:grid-cols-2 gap-4 sm:gap-6">
          {/* 查询面板 */}
          <div className="glass p-4 sm:p-6 rounded-2xl shadow-xl order-2 xl:order-1" style={glassStyle}>
            <h2 className="text-xl sm:text-2xl font-semibold mb-3 sm:mb-4" style={{ color: 'var(--text-accent)' }}>
              Network Tools
            </h2>
            <div className="space-y-3 sm:space-y-4">
              {/* 节点选择 */}
              <div>
                <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                  Route Node
                </label>
                <select
                  value={selectedNode}
                  onChange={(e) => {
                    setSelectedNode(e.target.value);
                    setSelectedInterface("");
                  }}
                  disabled={nodesLoading}
                  className="glass w-full p-3 sm:p-4 rounded-xl border-none outline-none transition-all duration-200 text-sm sm:text-base"
                  style={inputStyle}
                >
                  <option value="">
                    {nodesLoading ? "Loading nodes..." : nodes.length === 0 ? "No nodes available" : "Select a node"}
                  </option>
                  {nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name} ({node.status === "online" ? "Online" : "Offline"})
                    </option>
                  ))}
                </select>
                {currentNode && currentNode.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {currentNode.tags.map((tag, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded text-xs"
                        style={{ background: 'var(--bg-secondary)', color: 'var(--text-accent)' }}
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 查询类型和 IP */}
              <div>
                <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                  Query Type
                </label>
                <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                  <select
                    value={queryType}
                    onChange={(e) => {
                      setQueryType(e.target.value as QueryType);
                      setSelectedInterface("");
                    }}
                    className="glass flex-1 p-3 sm:p-4 rounded-xl border-none outline-none transition-all duration-200 text-sm sm:text-base"
                    style={inputStyle}
                  >
                    {Object.entries(QUERY_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    placeholder="Enter IP address or hostname"
                    value={ip}
                    onChange={(e) => setIp(e.target.value)}
                    onKeyDown={handleKeyDown}
                    className="glass flex-1 p-3 sm:p-4 rounded-xl border-none outline-none transition-all duration-200 text-sm sm:text-base"
                    style={inputStyle}
                  />
                </div>
              </div>

              {/* 接口选择 (mtr/traceroute) */}
              {(queryType === 'mtr' || queryType === 'traceroute') && currentNode && currentNode.interfaces.length > 0 && (
                <div>
                  <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
                    Source Interface (optional)
                  </label>
                  <select
                    value={selectedInterface}
                    onChange={(e) => setSelectedInterface(e.target.value)}
                    className="glass w-full p-3 sm:p-4 rounded-xl border-none outline-none transition-all duration-200 text-sm sm:text-base"
                    style={inputStyle}
                  >
                    <option value="">Default</option>
                    {currentNode.interfaces.map((iface) => (
                      <option key={iface.name} value={iface.name}>
                        {iface.name} - {iface.description}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Turnstile widget — hidden via CSS, execute-only appearance */}
              <div id="turnstile-widget" style={{ position: 'absolute', opacity: 0, pointerEvents: 'none', height: 0, overflow: 'hidden' }}></div>

              <button
                onClick={fetchData}
                disabled={loading || verifying || !selectedNode}
                className="glass w-full sm:w-auto sm:px-6 py-3 sm:py-4 mt-3 rounded-xl font-medium transition-all duration-200 hover:scale-105 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed text-sm sm:text-base"
                style={{
                  background: 'var(--bg-secondary)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-primary)',
                  boxShadow: 'var(--shadow-primary) 0 4px 16px',
                }}
              >
                {loading ? "Querying..." : verifying ? "Verifying..." : "Query"}
              </button>
            </div>
          </div>

          {/* 结果面板 */}
          {(loading || result.length > 0) && (
            <div className="glass p-4 sm:p-6 rounded-2xl shadow-xl order-1 xl:order-2" style={glassStyle}>
              <h2 className="text-lg sm:text-xl lg:text-2xl font-semibold mb-3 sm:mb-4" style={{ color: 'var(--text-accent)' }}>
                Results - {QUERY_LABELS[queryType]}
                {resolvedIP && (
                  <span className="text-sm font-normal ml-2" style={{ color: 'var(--text-secondary)' }}>
                    (Resolved: {resolvedIP})
                  </span>
                )}
              </h2>
              <div className="h-full">
                {loading ? (
                  <div className="flex flex-col items-center justify-center h-48 sm:h-64">
                    <div
                      className="animate-spin h-8 w-8 sm:h-12 sm:w-12 border-4 rounded-full mb-4"
                      style={{ borderColor: 'var(--border-primary)', borderTopColor: 'var(--text-accent)' }}
                    />
                    <span className="text-base sm:text-lg text-center" style={{ color: 'var(--text-primary)' }}>
                      Querying...
                    </span>
                  </div>
                ) : (
                  <>
                    {/* MTR & BGP — 纯文本输出 */}
                    {(queryType === 'mtr' || queryType === 'bgp') && (
                      <div className="rounded-xl p-3 sm:p-4 overflow-auto max-h-64 sm:max-h-80 lg:max-h-96" style={preBoxStyle}>
                        <pre className="whitespace-pre-wrap font-mono text-xs sm:text-sm leading-relaxed break-all sm:break-normal" style={{ color: 'var(--text-primary)' }}>
                          {result.join("\n")}
                        </pre>
                      </div>
                    )}

                    {/* Ping — 逐行卡片 */}
                    {queryType === 'ping' && (
                      <div className="space-y-2 overflow-auto max-h-64 sm:max-h-80 lg:max-h-96">
                        {result.filter(line => line.trim()).map((line, index) => (
                          <div key={index} className="glass p-3 sm:p-4 rounded-lg transition-all duration-200 hover:scale-[1.01]" style={cardStyle}>
                            <pre className="whitespace-pre-wrap font-mono text-xs sm:text-sm" style={{ color: 'var(--text-primary)' }}>
                              {line}
                            </pre>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Traceroute — 结构化卡片 */}
                    {queryType === 'traceroute' && (
                      <div className="space-y-2 overflow-auto max-h-64 sm:max-h-80 lg:max-h-96">
                        {tracerouteHops.length > 0 ? (
                          tracerouteHops.map((hop, index) => (
                            <div key={index} className="glass p-3 sm:p-4 rounded-lg transition-all duration-200 hover:scale-[1.01]" style={cardStyle}>
                              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                                <div className="font-bold text-lg sm:text-xl min-w-[40px]" style={{ color: 'var(--text-accent)' }}>
                                  {hop.hopNum}
                                </div>
                                <div className="flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-sm sm:text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                                      {hop.ip}
                                    </span>
                                    {hop.asn && hop.asn !== '*' && (
                                      <span className="px-2 py-0.5 rounded text-xs font-medium" style={{ background: 'var(--bg-secondary)', color: 'var(--text-accent)' }}>
                                        {hop.asn}
                                      </span>
                                    )}
                                    {hop.location && (
                                      <span className="text-xs sm:text-sm" style={{ color: 'var(--text-secondary)' }}>
                                        {hop.location}
                                      </span>
                                    )}
                                  </div>
                                  {hop.hostname && (
                                    <div className="font-mono text-xs sm:text-sm" style={{ color: 'var(--text-secondary)' }}>
                                      {hop.hostname}
                                    </div>
                                  )}
                                  {hop.rtt && (
                                    <div className="text-xs sm:text-sm font-medium" style={{ color: 'var(--text-accent)' }}>
                                      {hop.rtt}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          ))
                        ) : (
                          <div className="rounded-xl p-3 sm:p-4" style={preBoxStyle}>
                            <pre className="whitespace-pre-wrap font-mono text-xs sm:text-sm leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                              {result.join("\n")}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <footer className="mt-8 sm:mt-12 py-4 sm:py-6" style={{ borderTop: '1px solid var(--border-primary)' }}>
        <div className="text-center max-w-7xl mx-auto px-3 sm:px-6">
          <p className="text-xs sm:text-sm" style={{ color: 'var(--text-secondary)' }}>
            © 2019-{new Date().getFullYear()} JSMSR Network. All rights reserved.
          </p>
          <p className="text-xs mt-1 font-mono" style={{ color: 'var(--text-secondary)', opacity: 0.6 }}>
            {__COMMIT_HASH__}
          </p>
        </div>
      </footer>
    </div>
  );
};

export default App;
