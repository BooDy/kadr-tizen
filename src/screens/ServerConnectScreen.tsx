import { useState, useEffect, useRef } from 'react';
import { discoverLocalServers, verifyServer } from '../api/discovery';
import { DiscoveredServer } from '../types/kadr';
import { TVButton } from '../components/tv/TVButton';
import { TVCard } from '../components/tv/TVCard';
import { useFocusContext } from '../navigation/FocusContext';
import { TVKeys } from '../navigation/keys';
import { isTextInputElement, useFocusable } from '../navigation/useFocusable';
import { Wifi, RefreshCw } from 'lucide-react';

export interface ServerConnectScreenProps {
  onServerSelected: (url: string, name: string) => void;
  onRequestExit?: () => void;
}

export function formatServerUrl(input: string): string {
  const trimmed = input.trim();
  const withProtocol = trimmed.startsWith('http://') || trimmed.startsWith('https://')
    ? trimmed
    : `http://${trimmed}`;

  try {
    const parsed = new URL(withProtocol);
    if (!parsed.port) {
      parsed.port = '8492';
    }
    return parsed.pathname === '/' || !parsed.pathname
      ? `${parsed.protocol}//${parsed.host}`
      : `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, '');
  } catch {
    return withProtocol;
  }
}

export function ServerConnectScreen({ onServerSelected, onRequestExit }: ServerConnectScreenProps) {
  const [scanning, setScanning] = useState(true);
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  const [manualIp, setManualIp] = useState('192.168.1.');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [setupRequiredServer, setSetupRequiredServer] = useState<{
    url: string;
    name: string;
  } | null>(null);

  const { activeTrap, getActiveTrap } = useFocusContext();
  const activeTrapRef = useRef(activeTrap);
  activeTrapRef.current = activeTrap;

  const onRequestExitRef = useRef(onRequestExit);
  onRequestExitRef.current = onRequestExit;

  const { ref: inputRef, isFocused: isInputFocused } = useFocusable<HTMLInputElement>({
    id: 'manual-ip-input',
    groupId: 'manual',
    order: 1,
    onEnter: () => handleManualConnect(),
  });

  const runDiscovery = async (isCancelled?: () => boolean) => {
    setScanning(true);
    setErrorMsg(null);
    setSetupRequiredServer(null);
    try {
      const found = await discoverLocalServers();
      if (typeof isCancelled === 'function' && isCancelled()) return;
      setServers(found);
      setScanning(false);
      if (found.length === 1) {
        if (found[0].setup_completed === false) {
          setSetupRequiredServer({ url: found[0].url, name: found[0].name });
        } else {
          onServerSelected(found[0].url, found[0].name);
        }
      }
    } catch {
      if (typeof isCancelled === 'function' && isCancelled()) return;
      setServers([]);
      setScanning(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    runDiscovery(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const currentTrap = getActiveTrap?.() ?? activeTrapRef.current;
      if (currentTrap) return;

      const targetEl = e.target as HTMLElement | null;
      if (
        targetEl?.closest?.(
          '[aria-modal="true"], [role="dialog"], [role="alertdialog"], [data-modal-overlay="true"]'
        ) ||
        (typeof document !== 'undefined' &&
          document.querySelector(
            '[aria-modal="true"], [role="dialog"], [role="alertdialog"], [data-modal-overlay="true"]'
          ))
      ) {
        return;
      }

      const code = e.keyCode || e.which;
      const activeEl =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

      if (
        (code === TVKeys.BACKSPACE || e.key === 'Backspace') &&
        (isTextInputElement(activeEl) || isTextInputElement(targetEl))
      ) {
        return;
      }

      if (
        code === TVKeys.BACK_TIZEN ||
        code === TVKeys.BACK_WEB ||
        code === TVKeys.BACKSPACE ||
        e.key === 'Escape' ||
        e.key === 'Backspace'
      ) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (isTextInputElement(activeEl)) {
          activeEl.blur();
          return;
        }
        onRequestExitRef.current?.();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [getActiveTrap]);

  const handleManualConnect = async () => {
    setErrorMsg(null);
    setSetupRequiredServer(null);
    const url = formatServerUrl(manualIp);
    const verified = await verifyServer(url);
    if (verified) {
      if (verified.setup_completed === false) {
        setSetupRequiredServer({ url, name: verified.name });
      } else {
        onServerSelected(url, verified.name);
      }
    } else {
      setErrorMsg('Could not reach Kadr server at this IP/port.');
    }
  };

  return (
    <div className="w-full h-full flex flex-col items-center justify-center bg-[#2A0A0A] p-16 select-none">
      <div className="flex flex-col items-center mb-6">
        <img
          src="./kadr-logo.png"
          alt="Kadr"
          className="h-20 w-auto mb-4 object-contain"
          style={{ height: '80px', width: 'auto', maxHeight: '80px' }}
          height="80"
        />
        <h1 className="text-5xl font-black text-[#F5E5E5]">Connect to Kadr</h1>
      </div>

      {setupRequiredServer && (
        <div
          data-testid="setup-required-banner"
          role="alert"
          className="mb-6 max-w-2xl px-6 py-4 rounded-2xl bg-[#FFB800]/15 border border-[#FFB800]/40 text-center"
        >
          <p className="text-xl font-bold text-[#FFB800] mb-1">
            Server Setup Required ({setupRequiredServer.name})
          </p>
          <p className="text-base text-[#F5E5E5]/90">
            Open <span className="font-mono text-[#FFB800]">{setupRequiredServer.url}</span> in a
            browser to finish initial setup and create an admin account, then retry connecting.
          </p>
        </div>
      )}

      {scanning ? (
        <div className="flex flex-col items-center my-12">
          <Wifi className="w-16 h-16 text-[#FF6B00] animate-pulse mb-4" />
          <p className="text-2xl text-[#F5E5E5]/90">Searching your Wi-Fi/LAN for Kadr servers...</p>
        </div>
      ) : servers.length > 0 ? (
        <div className="flex flex-col items-center my-8">
          <h2 className="text-2xl text-[#F5E5E5]/90 mb-6">Select Discovered Server:</h2>
          <div className="flex items-center">
            {servers.map((s, idx) => (
              <TVCard
                key={s.server_id}
                id={`server-${s.server_id}`}
                groupId="servers"
                title={s.name}
                subtitle={s.setup_completed === false ? `${s.url} • Setup Required` : s.url}
                onSelect={() => {
                  if (s.setup_completed === false) {
                    setSetupRequiredServer({ url: s.url, name: s.name });
                  } else {
                    setSetupRequiredServer(null);
                    onServerSelected(s.url, s.name);
                  }
                }}
                autoFocus={idx === 0}
                className="mr-6 last:mr-0"
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center my-8">
          <p className="text-xl text-[#5C3C3C] mb-4">No servers discovered on the local network.</p>
          <div className="flex items-center mt-4">
            <input
              ref={inputRef}
              id="manual-ip-input"
              type="text"
              value={manualIp}
              onChange={(e) => setManualIp(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleManualConnect();
              }}
              placeholder="e.g. 192.168.1.100"
              className={`bg-[#3B1111] border px-6 py-4 rounded-xl text-xl text-[#F5E5E5] outline-none w-96 text-center transition-all mr-4 ${
                isInputFocused
                  ? 'border-[#FFB800] ring-4 ring-[#FFB800]/30'
                  : 'border-[rgba(245,229,229,0.08)] focus:border-[#FF6B00]'
              }`}
            />
            <TVButton
              id="manual-connect-btn"
              groupId="manual"
              order={2}
              onEnter={handleManualConnect}
              onClick={handleManualConnect}
              autoFocus
            >
              Connect
            </TVButton>
          </div>
          {errorMsg && <p className="text-[#D43F15] mt-4 text-lg">{errorMsg}</p>}
        </div>
      )}

      <div className="mt-8">
        <TVButton
          id="retry-discovery-btn"
          groupId="retry"
          variant="secondary"
          onEnter={() => runDiscovery()}
          onClick={() => runDiscovery()}
        >
          <RefreshCw className="w-5 h-5 mr-2" /> Retry Auto-Discovery
        </TVButton>
      </div>
    </div>
  );
}
