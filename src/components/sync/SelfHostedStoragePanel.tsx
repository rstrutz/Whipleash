import { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { db } from '../../db';
import type { ActiveConnectionState, OAuthOverridesState } from '../../db/syncKV';
import {
  clearOAuthOverrides,
  DEFAULT_S3_PREFIX,
  DEFAULT_S3_REGION,
  DEFAULT_WEBDAV_BASE_FOLDER,
  getEnvOAuthDefaults,
  loadOAuthOverrides,
  s3Provider,
  saveOAuthOverrides,
  testS3Connection,
  testWebDavConnection,
  webDavProvider,
  type ConnectionTestResult,
  type ConnectLaunchResult,
  type S3ConfigInput,
  type WebDavConfigInput,
} from '../../sync/providers';
import { formatUserError } from '../../utils/errors';

export type SelfHostedTab = 'webdav' | 's3' | 'keys';

interface ActionNotice {
  kind: 'success' | 'error';
  message: string;
}

interface SelfHostedStoragePanelProps {
  open: boolean;
  onToggleOpen: () => void;
  activeTab: SelfHostedTab;
  onSelectTab: (tab: SelfHostedTab) => void;
  isOnline: boolean;
  activeConnection: ActiveConnectionState | null;
  onConnectWebDav: (config: WebDavConfigInput) => Promise<ConnectLaunchResult>;
  onConnectS3: (config: S3ConfigInput) => Promise<ConnectLaunchResult>;
  onOverridesChanged: (overrides: OAuthOverridesState) => void;
}

export function SelfHostedStoragePanel({
  open,
  onToggleOpen,
  activeTab,
  onSelectTab,
  isOnline,
  activeConnection,
  onConnectWebDav,
  onConnectS3,
  onOverridesChanged,
}: SelfHostedStoragePanelProps) {
  const envDefaults = getEnvOAuthDefaults();

  // WebDAV form state
  const [davUrl, setDavUrl] = useState('');
  const [davUsername, setDavUsername] = useState('');
  const [davPassword, setDavPassword] = useState('');
  const [davBaseFolder, setDavBaseFolder] = useState(DEFAULT_WEBDAV_BASE_FOLDER);
  const [davTesting, setDavTesting] = useState(false);
  const [davConnecting, setDavConnecting] = useState(false);
  const [davTestResult, setDavTestResult] = useState<ConnectionTestResult | null>(null);

  // S3 / Cloudflare R2 form state
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Bucket, setS3Bucket] = useState('');
  const [s3Region, setS3Region] = useState(DEFAULT_S3_REGION);
  const [s3AccessKey, setS3AccessKey] = useState('');
  const [s3SecretKey, setS3SecretKey] = useState('');
  const [s3Prefix, setS3Prefix] = useState(DEFAULT_S3_PREFIX);
  const [s3Testing, setS3Testing] = useState(false);
  const [s3Connecting, setS3Connecting] = useState(false);
  const [s3TestResult, setS3TestResult] = useState<ConnectionTestResult | null>(null);

  // Custom App Keys state (explicit Save Override / Clear Override only, zero onBlur writes)
  const [dropboxAppKeyInput, setDropboxAppKeyInput] = useState('');
  const [googleClientIdInput, setGoogleClientIdInput] = useState('');
  const [onedriveClientIdInput, setOnedriveClientIdInput] = useState('');
  const [savingOverrides, setSavingOverrides] = useState(false);
  const [overrideNotice, setOverrideNotice] = useState<ActionNotice | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;

    void Promise.all([
      loadOAuthOverrides(db),
      webDavProvider.readState(),
      s3Provider.readState(),
    ]).then(([overrides, savedDav, savedS3]) => {
      if (!active) return;
      setDropboxAppKeyInput(overrides.dropboxAppKey ?? '');
      setGoogleClientIdInput(overrides.googleClientId ?? '');
      setOnedriveClientIdInput(overrides.onedriveClientId ?? '');

      if (savedDav) {
        setDavUrl((prev) => prev || savedDav.serverUrl);
        setDavUsername((prev) => prev || savedDav.username);
        setDavBaseFolder((prev) => (prev === DEFAULT_WEBDAV_BASE_FOLDER ? savedDav.baseFolder : prev));
      }
      if (savedS3) {
        setS3Endpoint((prev) => prev || savedS3.endpointUrl);
        setS3Bucket((prev) => prev || savedS3.bucket);
        setS3Region((prev) => (prev === DEFAULT_S3_REGION ? savedS3.region : prev));
        setS3AccessKey((prev) => prev || savedS3.accessKeyId);
        setS3Prefix((prev) => (prev === DEFAULT_S3_PREFIX ? savedS3.prefix : prev));
      }
    });

    return () => {
      active = false;
    };
  }, [open]);

  const blockedByOtherProvider = (target: 'webdav' | 's3'): boolean =>
    Boolean(activeConnection && activeConnection.provider !== target);

  const handleTestWebDav = async () => {
    if (davTesting || davConnecting) return;
    setDavTesting(true);
    setDavTestResult(null);
    try {
      const result = await testWebDavConnection({
        serverUrl: davUrl,
        username: davUsername,
        password: davPassword,
        baseFolder: davBaseFolder,
      });
      setDavTestResult(result);
    } finally {
      setDavTesting(false);
    }
  };

  const handleConnectWebDav = async () => {
    if (davTesting || davConnecting || blockedByOtherProvider('webdav')) return;
    setDavConnecting(true);
    setDavTestResult(null);
    try {
      const res = await onConnectWebDav({
        serverUrl: davUrl,
        username: davUsername,
        password: davPassword,
        baseFolder: davBaseFolder,
      });
      if (res.status === 'connected') {
        setDavTestResult({
          ok: true,
          category: 'ok',
          summary: 'Connected to WebDAV. Syncing now.',
        });
      } else if (res.status === 'offline' || res.status === 'error') {
        setDavTestResult({
          ok: false,
          category: res.status === 'offline' ? 'offline' : 'server-error',
          summary: res.message,
        });
      }
    } finally {
      setDavConnecting(false);
    }
  };

  const handleTestS3 = async () => {
    if (s3Testing || s3Connecting) return;
    setS3Testing(true);
    setS3TestResult(null);
    try {
      const result = await testS3Connection({
        endpointUrl: s3Endpoint,
        bucket: s3Bucket,
        region: s3Region,
        accessKeyId: s3AccessKey,
        secretAccessKey: s3SecretKey,
        prefix: s3Prefix,
      });
      setS3TestResult(result);
    } finally {
      setS3Testing(false);
    }
  };

  const handleConnectS3 = async () => {
    if (s3Testing || s3Connecting || blockedByOtherProvider('s3')) return;
    setS3Connecting(true);
    setS3TestResult(null);
    try {
      const res = await onConnectS3({
        endpointUrl: s3Endpoint,
        bucket: s3Bucket,
        region: s3Region,
        accessKeyId: s3AccessKey,
        secretAccessKey: s3SecretKey,
        prefix: s3Prefix,
      });
      if (res.status === 'connected') {
        setS3TestResult({
          ok: true,
          category: 'ok',
          summary: 'Connected to S3 / R2. Syncing now.',
        });
      } else if (res.status === 'offline' || res.status === 'error') {
        setS3TestResult({
          ok: false,
          category: res.status === 'offline' ? 'offline' : 'server-error',
          summary: res.message,
        });
      }
    } finally {
      setS3Connecting(false);
    }
  };

  const handleSaveOverrides = async () => {
    if (savingOverrides) return;
    setSavingOverrides(true);
    setOverrideNotice(null);
    try {
      const saved = await saveOAuthOverrides(
        {
          dropboxAppKey: dropboxAppKeyInput,
          googleClientId: googleClientIdInput,
          onedriveClientId: onedriveClientIdInput,
        },
        db,
      );
      setDropboxAppKeyInput(saved.dropboxAppKey ?? '');
      setGoogleClientIdInput(saved.googleClientId ?? '');
      setOnedriveClientIdInput(saved.onedriveClientId ?? '');
      onOverridesChanged(saved);
      setOverrideNotice({
        kind: 'success',
        message: 'Custom sync keys saved.',
      });
    } catch (err) {
      setOverrideNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to save custom sync keys.'),
      });
    } finally {
      setSavingOverrides(false);
    }
  };

  const handleClearOverrides = async () => {
    if (savingOverrides) return;
    setSavingOverrides(true);
    setOverrideNotice(null);
    try {
      const cleared = await clearOAuthOverrides(db);
      setDropboxAppKeyInput('');
      setGoogleClientIdInput('');
      setOnedriveClientIdInput('');
      onOverridesChanged(cleared);
      setOverrideNotice({
        kind: 'success',
        message: 'Custom sync keys cleared. Using app defaults.',
      });
    } catch (err) {
      setOverrideNotice({
        kind: 'error',
        message: formatUserError(err, 'Failed to clear custom sync keys.'),
      });
    } finally {
      setSavingOverrides(false);
    }
  };

  const inputClass =
    'w-full rounded-md border border-border-subtle bg-surface-1 px-3 py-1.5 font-mono text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base';

  return (
    <div className="rounded-lg border border-border-subtle bg-canvas">
      <button
        type="button"
        data-testid="self-hosted-storage-toggle"
        aria-expanded={open}
        onClick={onToggleOpen}
        className="flex min-h-[44px] w-full select-none items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink-primary md:min-h-[36px]"
      >
        <span>Self-hosted / Advanced storage</span>
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
        )}
      </button>

      {open && (
        <div
          data-testid="self-hosted-storage-panel"
          className="space-y-3.5 border-t border-border-subtle px-3.5 py-3.5"
        >
          {/* Segmented mode selector */}
          <div
            role="tablist"
            aria-label="Self-hosted and advanced storage options"
            className="inline-flex w-full rounded-lg border border-border-subtle bg-surface-1 p-0.5 sm:w-auto"
          >
            {(
              [
                { id: 'webdav', label: 'WebDAV' },
                { id: 's3', label: 'S3 / R2' },
                { id: 'keys', label: 'App Keys' },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`self-hosted-tab-${tab.id}`}
                  onClick={() => onSelectTab(tab.id)}
                  className={`min-h-[44px] flex-1 select-none whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors sm:flex-none md:min-h-[32px] md:px-2.5 ${
                    selected
                      ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* WebDAV Panel */}
          {activeTab === 'webdav' && (
            <div data-testid="self-hosted-webdav-form" className="space-y-3">
              <p className="text-[11px] leading-relaxed text-ink-secondary">
                Connect Nextcloud, ownCloud, Synology, or any WebDAV server. Supports auto-importing
                files dropped into <code className="text-ink-primary">/Inbox/</code>.
              </p>

              <div className="space-y-1">
                <label htmlFor="webdav-server-url" className="block text-xs font-medium text-ink-primary">
                  Server URL
                </label>
                <input
                  id="webdav-server-url"
                  data-testid="webdav-server-url-input"
                  type="url"
                  value={davUrl}
                  onChange={(e) => setDavUrl(e.target.value)}
                  placeholder="https://cloud.example.com/remote.php/dav/files/you"
                  autoComplete="url"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="webdav-username" className="block text-xs font-medium text-ink-primary">
                    Username
                  </label>
                  <input
                    id="webdav-username"
                    data-testid="webdav-username-input"
                    type="text"
                    value={davUsername}
                    onChange={(e) => setDavUsername(e.target.value)}
                    placeholder="username"
                    autoComplete="username"
                    spellCheck={false}
                    className={inputClass}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="webdav-password" className="block text-xs font-medium text-ink-primary">
                    Password / App password
                  </label>
                  <input
                    id="webdav-password"
                    data-testid="webdav-password-input"
                    type="password"
                    value={davPassword}
                    onChange={(e) => setDavPassword(e.target.value)}
                    placeholder="App password"
                    autoComplete="current-password"
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="webdav-base-folder" className="block text-xs font-medium text-ink-primary">
                  Base folder (optional)
                </label>
                <input
                  id="webdav-base-folder"
                  data-testid="webdav-base-folder-input"
                  type="text"
                  value={davBaseFolder}
                  onChange={(e) => setDavBaseFolder(e.target.value)}
                  placeholder={DEFAULT_WEBDAV_BASE_FOLDER}
                  autoComplete="off"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <p
                data-testid="webdav-device-local-note"
                className="text-[11px] text-ink-muted"
              >
                Credentials stay on this device only and are wiped when you disconnect.
              </p>

              {blockedByOtherProvider('webdav') && (
                <p className="text-[11px] text-accent">
                  Disconnect your current cloud storage above before connecting WebDAV.
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  data-testid="webdav-test-btn"
                  onClick={() => void handleTestWebDav()}
                  disabled={davTesting || davConnecting || !davUrl.trim()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px]"
                >
                  {davTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{davTesting ? 'Testing…' : 'Test connection'}</span>
                </button>

                <button
                  type="button"
                  data-testid="webdav-connect-btn"
                  onClick={() => void handleConnectWebDav()}
                  disabled={
                    !isOnline ||
                    davTesting ||
                    davConnecting ||
                    !davUrl.trim() ||
                    blockedByOtherProvider('webdav')
                  }
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink-primary ring-1 ring-border-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px]"
                >
                  {davConnecting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {activeConnection?.provider === 'webdav'
                      ? 'Save & Reconnect WebDAV'
                      : 'Connect WebDAV'}
                  </span>
                </button>
              </div>

              {davTestResult && (
                <div
                  role={davTestResult.ok ? 'status' : 'alert'}
                  data-testid="webdav-test-result"
                  data-diagnostic-category={davTestResult.category}
                  className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                    davTestResult.ok
                      ? 'border-success-border bg-success-soft text-success'
                      : 'border-danger-border bg-danger-soft text-danger'
                  }`}
                >
                  {davTestResult.ok ? (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">{davTestResult.summary}</p>
                    {davTestResult.detail && (
                      <p className="text-[11px] leading-relaxed text-ink-secondary">
                        {davTestResult.detail}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* S3 / Cloudflare R2 Panel */}
          {activeTab === 's3' && (
            <div data-testid="self-hosted-s3-form" className="space-y-3">
              <p className="text-[11px] leading-relaxed text-ink-secondary">
                Connect Cloudflare R2, AWS S3, MinIO, or any S3-compatible bucket.
              </p>

              <div className="space-y-1">
                <label htmlFor="s3-endpoint-url" className="block text-xs font-medium text-ink-primary">
                  Endpoint URL
                </label>
                <input
                  id="s3-endpoint-url"
                  data-testid="s3-endpoint-input"
                  type="url"
                  value={s3Endpoint}
                  onChange={(e) => setS3Endpoint(e.target.value)}
                  placeholder="https://<account-id>.r2.cloudflarestorage.com"
                  autoComplete="url"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="s3-bucket" className="block text-xs font-medium text-ink-primary">
                    Bucket
                  </label>
                  <input
                    id="s3-bucket"
                    data-testid="s3-bucket-input"
                    type="text"
                    value={s3Bucket}
                    onChange={(e) => setS3Bucket(e.target.value)}
                    placeholder="my-songbook"
                    autoComplete="off"
                    spellCheck={false}
                    className={inputClass}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="s3-region" className="block text-xs font-medium text-ink-primary">
                    Region
                  </label>
                  <input
                    id="s3-region"
                    data-testid="s3-region-input"
                    type="text"
                    value={s3Region}
                    onChange={(e) => setS3Region(e.target.value)}
                    placeholder={DEFAULT_S3_REGION}
                    autoComplete="off"
                    spellCheck={false}
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="s3-access-key" className="block text-xs font-medium text-ink-primary">
                    Access Key ID
                  </label>
                  <input
                    id="s3-access-key"
                    data-testid="s3-access-key-input"
                    type="text"
                    value={s3AccessKey}
                    onChange={(e) => setS3AccessKey(e.target.value)}
                    placeholder="AKIA..."
                    autoComplete="off"
                    spellCheck={false}
                    className={inputClass}
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="s3-secret-key" className="block text-xs font-medium text-ink-primary">
                    Secret Access Key
                  </label>
                  <input
                    id="s3-secret-key"
                    data-testid="s3-secret-key-input"
                    type="password"
                    value={s3SecretKey}
                    onChange={(e) => setS3SecretKey(e.target.value)}
                    placeholder="Secret key"
                    autoComplete="off"
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="s3-prefix" className="block text-xs font-medium text-ink-primary">
                  Folder prefix (optional)
                </label>
                <input
                  id="s3-prefix"
                  data-testid="s3-prefix-input"
                  type="text"
                  value={s3Prefix}
                  onChange={(e) => setS3Prefix(e.target.value)}
                  placeholder={DEFAULT_S3_PREFIX}
                  autoComplete="off"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <p
                data-testid="s3-device-local-note"
                className="text-[11px] text-ink-muted"
              >
                Credentials stay on this device only and are wiped when you disconnect.
              </p>

              {blockedByOtherProvider('s3') && (
                <p className="text-[11px] text-accent">
                  Disconnect your current cloud storage above before connecting S3 / R2.
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  data-testid="s3-test-btn"
                  onClick={() => void handleTestS3()}
                  disabled={
                    s3Testing ||
                    s3Connecting ||
                    !s3Endpoint.trim() ||
                    !s3Bucket.trim() ||
                    !s3AccessKey.trim() ||
                    !s3SecretKey.trim()
                  }
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px]"
                >
                  {s3Testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{s3Testing ? 'Testing…' : 'Test connection'}</span>
                </button>

                <button
                  type="button"
                  data-testid="s3-connect-btn"
                  onClick={() => void handleConnectS3()}
                  disabled={
                    !isOnline ||
                    s3Testing ||
                    s3Connecting ||
                    !s3Endpoint.trim() ||
                    !s3Bucket.trim() ||
                    !s3AccessKey.trim() ||
                    !s3SecretKey.trim() ||
                    blockedByOtherProvider('s3')
                  }
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink-primary ring-1 ring-border-strong transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px]"
                >
                  {s3Connecting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {activeConnection?.provider === 's3'
                      ? 'Save & Reconnect S3 / R2'
                      : 'Connect S3 / R2'}
                  </span>
                </button>
              </div>

              {s3TestResult && (
                <div
                  role={s3TestResult.ok ? 'status' : 'alert'}
                  data-testid="s3-test-result"
                  data-diagnostic-category={s3TestResult.category}
                  className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${
                    s3TestResult.ok
                      ? 'border-success-border bg-success-soft text-success'
                      : 'border-danger-border bg-danger-soft text-danger'
                  }`}
                >
                  {s3TestResult.ok ? (
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">{s3TestResult.summary}</p>
                    {s3TestResult.detail && (
                      <p className="text-[11px] leading-relaxed text-ink-secondary">
                        {s3TestResult.detail}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Custom App Keys Panel (self-hosted builds) */}
          {activeTab === 'keys' && (
            <div data-testid="self-hosted-keys-form" className="space-y-3">
              <p className="text-[11px] leading-relaxed text-ink-secondary">
                Optional overrides for self-hosted builds. Keys are saved locally only when you
                click <strong className="text-ink-primary">Save Override</strong>.
              </p>

              <div className="space-y-1">
                <label
                  htmlFor="override-dropbox-app-key"
                  className="block text-xs font-medium text-ink-primary"
                >
                  Dropbox App Key
                  {envDefaults.dropboxAppKey && (
                    <span className="ml-1.5 text-[11px] font-normal text-ink-secondary">
                      (env default pre-configured)
                    </span>
                  )}
                </label>
                <input
                  id="override-dropbox-app-key"
                  type="text"
                  value={dropboxAppKeyInput}
                  onChange={(e) => setDropboxAppKeyInput(e.target.value)}
                  placeholder="e.g. a1b2c3d4e5f6g7h"
                  autoComplete="off"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="override-google-client-id"
                  className="block text-xs font-medium text-ink-primary"
                >
                  Google Web Client ID
                  {envDefaults.googleClientId && (
                    <span className="ml-1.5 text-[11px] font-normal text-ink-secondary">
                      (env default pre-configured)
                    </span>
                  )}
                </label>
                <input
                  id="override-google-client-id"
                  type="text"
                  value={googleClientIdInput}
                  onChange={(e) => setGoogleClientIdInput(e.target.value)}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  autoComplete="off"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="override-onedrive-client-id"
                  className="block text-xs font-medium text-ink-primary"
                >
                  OneDrive Client ID
                  {envDefaults.onedriveClientId && (
                    <span className="ml-1.5 text-[11px] font-normal text-ink-secondary">
                      (env default pre-configured)
                    </span>
                  )}
                </label>
                <input
                  id="override-onedrive-client-id"
                  data-testid="override-onedrive-client-id-input"
                  type="text"
                  value={onedriveClientIdInput}
                  onChange={(e) => setOnedriveClientIdInput(e.target.value)}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  autoComplete="off"
                  spellCheck={false}
                  className={inputClass}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  data-testid="save-oauth-override-btn"
                  onClick={() => void handleSaveOverrides()}
                  disabled={savingOverrides}
                  className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-ink-primary ring-1 ring-border-strong transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[32px]"
                >
                  <span>Save Override</span>
                </button>

                <button
                  type="button"
                  data-testid="clear-oauth-override-btn"
                  onClick={() => void handleClearOverrides()}
                  disabled={savingOverrides}
                  className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-ink-primary disabled:opacity-50 md:min-h-[32px]"
                >
                  <span>Clear Override</span>
                </button>
              </div>

              {overrideNotice && (
                <p
                  role={overrideNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`text-xs ${
                    overrideNotice.kind === 'error' ? 'text-danger' : 'text-success'
                  }`}
                >
                  {overrideNotice.message}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
