import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export function PrivacyPage() {
  return (
    <div
      className="h-dvh w-full overflow-y-auto bg-canvas text-ink-primary"
      style={{
        paddingTop: 'max(1.5rem, env(safe-area-inset-top))',
        paddingBottom: 'max(3rem, env(safe-area-inset-bottom))',
        paddingLeft: 'max(1rem, env(safe-area-inset-left))',
        paddingRight: 'max(1rem, env(safe-area-inset-right))',
      }}
    >
      <div className="mx-auto max-w-3xl space-y-8 px-2 sm:px-4">
        <header className="space-y-4 border-b border-border-subtle pb-6">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover fine-md:min-h-[32px]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Whipleash</span>
          </Link>

          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight text-ink-primary">
              Privacy Policy
            </h1>
            <p className="text-xs text-ink-secondary">
              Whipleash · Local-First Songbook &amp; Setlist Manager · Last updated: December 2026
            </p>
          </div>
        </header>

        <main className="space-y-6 text-sm leading-relaxed text-ink-secondary">
          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
              1. Zero-Backend, Local-First Architecture
            </h2>
            <p>
              Whipleash is a static, client-side Progressive Web App (PWA) with{' '}
              <strong className="font-medium text-ink-primary">no Whipleash backend servers</strong>,
              no user accounts, no advertising SDKs, no telemetry, and no analytics tracking.
            </p>
            <p>
              All songs, folders, setlists, lyrics, tabs, PDFs, audio tracks, and attachments you
              create or import are stored directly on your device using your browser&apos;s local
              storage (<code className="text-ink-primary">IndexedDB</code>,{' '}
              <code className="text-ink-primary">localStorage</code>, and{' '}
              <code className="text-ink-primary">sessionStorage</code>). Your library never passes
              through any Whipleash-operated server.
            </p>
            <div data-testid="privacy-audio-to-tab-disclosure" className="space-y-2.5 pt-1">
              <p>
                On-device audio tools like{' '}
                <strong className="font-medium text-ink-primary">Audio to Tab</strong> and the
                desktop <strong className="font-medium text-ink-primary">Mix stems</strong> practice
                stem mixer run strictly in your browser with zero uploads:
              </p>
              <ul className="list-disc space-y-2 pl-5">
                <li>
                  <strong className="font-medium text-ink-primary">
                    On-demand model downloads:
                  </strong>{' '}
                  Downloads only the model files needed for your chosen instruments, mode, and
                  hardware tier from{' '}
                  <code className="text-ink-primary">models.whipleash.app</code> (44
                  SHA-256-verified lazy-loaded runtime assets in{' '}
                  <code className="text-ink-primary">manifest-v4.json</code>, totaling
                  2,058,432,787 bytes across all tiers; typical downloads are about 25 to 165 MB on
                  mobile, 44 to 550 MB on desktop depending on solo vs. full-mix instruments, or
                  ~600 MB extra when opting into desktop High detail).
                </li>
                <li>
                  <strong className="font-medium text-ink-primary">Local audio processing:</strong>{' '}
                  Your audio, including live microphone recordings made with{' '}
                  <strong className="font-medium text-ink-primary">Record riff</strong>, Voice
                  Memos, and the Chromatic Tuner, is processed strictly on your device with zero
                  uploads.
                </li>
                <li>
                  <strong className="font-medium text-ink-primary">
                    Local caches &amp; cleanup:
                  </strong>{' '}
                  Downloaded runtime models stay cached offline in browser OPFS (
                  <code className="text-ink-primary">whipleash-transcribe-opfs-v4</code>) and Cache
                  Storage (<code className="text-ink-primary">whipleash-transcribe-v2</code>),
                  separated practice stems stay cached locally in OPFS (
                  <code className="text-ink-primary">whipleash-song-stems-v1</code>), and recent
                  transcription drafts (compact note drafts only, zero audio blobs) are stored in{' '}
                  <code className="text-ink-primary">whipleash-transcribe-drafts-v1</code> Cache
                  Storage. None of these local caches are synced to cloud storage or included in{' '}
                  <code className="text-ink-primary">.zip</code> /{' '}
                  <code className="text-ink-primary">.whipleash.zip</code> exports, and each can be
                  cleared anytime from{' '}
                  <strong className="font-medium text-ink-primary">
                    Settings → Device Storage
                  </strong>{' '}
                  or the <code className="text-ink-primary">?</code> help dialog.
                </li>
                <li>
                  <strong className="font-medium text-ink-primary">
                    Third-party model licenses:
                  </strong>{' '}
                  Externally hosted runtime weights include MIT-licensed models (such as{' '}
                  <code className="text-ink-primary">starrytong/SCNet</code> SCNet-XL, BS-RoFormer,
                  and HTDemucs), CC BY 4.0 symbolic piano weights (
                  <code className="text-ink-primary">cheriell/PM2S</code>), CC BY-NC 4.0
                  non-commercial weights (LarsNet drum sub-stem models from{' '}
                  <code className="text-ink-primary">polimi-ispl/larsnet</code> and MuScriptor Small
                  / Medium from Kyutai &amp; Mirelo), and CC BY-NC-SA 4.0 non-commercial weights (
                  <code className="text-ink-primary">danmor/guitab</code>,{' '}
                  <code className="text-ink-primary">mazun/rekord</code>,{' '}
                  <code className="text-ink-primary">openvpi/GAME</code>,{' '}
                  <code className="text-ink-primary">MZehren/ADTOF</code>,{' '}
                  <code className="text-ink-primary">Yujia-Yan/Skipping-The-Frame-Level</code>, and{' '}
                  <code className="text-ink-primary">
                    Sucial/Dereverb-Echo_Mel_Band_Roformer
                  </code>
                  ). Full attributions, licenses, and exact byte sizes for all 44 externally hosted
                  runtime assets are listed in{' '}
                  <code className="text-ink-primary">THIRD_PARTY_NOTICES.md</code>.
                </li>
              </ul>
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
              2. Optional Cloud Sync (You Control Your Cloud Storage)
            </h2>
            <p>
              Cloud sync is strictly optional. If you choose to connect a personal cloud storage
              provider or self-hosted server, your browser communicates directly with that
              provider&apos;s official API or endpoint over HTTPS using tokens or credentials stored
              solely on your device. You can also mark any individual song as{' '}
              <strong className="font-medium text-ink-primary">Local only</strong> to exclude it
              from cloud sync on this device.
            </p>

            <div className="space-y-3 rounded-xl border border-border-subtle bg-surface-1 p-4 text-xs leading-relaxed text-ink-secondary">
              <div>
                <h3 className="font-semibold text-ink-primary">Dropbox (PKCE App Folder)</h3>
                <p className="mt-1">
                  When connecting Dropbox, Whipleash uses OAuth 2.0 with PKCE scoped strictly to its
                  dedicated App Folder (<code className="text-ink-primary">/Apps/Whipleash/</code>).
                  Whipleash can only read and write files inside that folder and cannot access any
                  other files in your Dropbox account.
                </p>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <h3 className="font-semibold text-ink-primary">
                  Google Drive (<code className="text-ink-primary">drive.file</code> Scope &amp;
                  Limited Use)
                </h3>
                <p className="mt-1">
                  When connecting Google Drive, Whipleash requests only Google&apos;s
                  privacy-restricted <code className="text-ink-primary">drive.file</code> scope,
                  granting access exclusively to the{' '}
                  <code className="text-ink-primary">/Whipleash/</code> folder and files created by
                  Whipleash itself. Whipleash cannot see, list, or modify unrelated files in your
                  Google Drive.
                </p>
                <p className="mt-2">
                  Whipleash&apos;s use and transfer to any other app of information received from
                  Google APIs adheres to the{' '}
                  <a
                    href="https://developers.google.com/terms/api-services-user-data-policy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center text-accent underline underline-offset-2 hover:opacity-80 fine-md:inline fine-md:min-h-0"
                  >
                    Google API Services User Data Policy
                  </a>
                  , including the Limited Use requirements. Google Drive data is used solely to
                  sync your own songbook across your own devices and is never shared, sold, or used
                  for advertising or AI/ML model training.
                </p>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <h3 className="font-semibold text-ink-primary">
                  Microsoft OneDrive (Personal PKCE App Folder)
                </h3>
                <p className="mt-1">
                  When connecting OneDrive, Whipleash uses OAuth 2.0 with PKCE requesting only{' '}
                  <code className="text-ink-primary">Files.ReadWrite.AppFolder</code>, scoped
                  strictly to its dedicated App Folder (
                  <code className="text-ink-primary">/Apps/Whipleash/</code>) on your personal
                  Microsoft account. Whipleash can only read and write files inside that folder and
                  cannot access unrelated files in your OneDrive.
                </p>
              </div>

              <div className="border-t border-border-subtle pt-3">
                <h3 className="font-semibold text-ink-primary">
                  Self-Hosted WebDAV &amp; S3 / Cloudflare R2 Storage
                </h3>
                <p className="mt-1">
                  If you configure a self-hosted WebDAV server (such as Nextcloud, ownCloud, or
                  Synology) or an S3-compatible bucket (such as Cloudflare R2, AWS S3, or MinIO),
                  your browser connects directly to the URL you enter. Server URLs, app passwords,
                  and S3 access keys stay strictly on this device, are never sent to Whipleash, and
                  are wiped immediately when you disconnect.
                </p>
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
              3. Optional Online Lookups &amp; Embedded YouTube Videos
            </h2>
            <p data-testid="privacy-autofill-disclosure">
              Optional online <strong className="font-medium text-ink-primary">Song Info Template Search</strong>{' '}
              and <strong className="font-medium text-ink-primary">Auto-Fill</strong> run only when
              you explicitly search or tap them. They send only the song title and artist query you
              enter directly from your browser to the public{' '}
              <strong className="font-medium text-ink-primary">iTunes Search API</strong> (track
              metadata, cover artwork, and optional 30-second audio preview URL) and{' '}
              <strong className="font-medium text-ink-primary">LRCLIB</strong> (optional starter
              plain-text lyrics). When a 30-second audio preview is available during template
              confirmation, your browser may fetch and analyze it strictly locally on your device to
              estimate starting BPM and key without uploading any user data.
            </p>
            <p>
              If you add a YouTube reference element to a song and are online, Whipleash embeds the
              video using YouTube&apos;s privacy-enhanced domain (
              <code className="text-ink-primary">youtube-nocookie.com</code>). Playing an embedded
              video is subject to YouTube&apos;s and Google&apos;s privacy policies. No YouTube
              requests are made unless a song contains a YouTube element.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
              4. Disconnecting &amp; Deleting Your Data
            </h2>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong className="font-medium text-ink-primary">Disconnect cloud sync:</strong>{' '}
                Open{' '}
                <Link
                  to="/settings"
                  className="inline-flex min-h-[44px] items-center text-accent underline underline-offset-2 fine-md:inline fine-md:min-h-0"
                >
                  Settings
                </Link>{' '}
                and click <em>Disconnect</em> to revoke and clear active browser tokens or saved
                WebDAV / S3 credentials. You can also revoke Whipleash&apos;s app permission at any
                time from your Dropbox Connected Apps, Google Account security settings, or
                Microsoft Account permissions page.
              </li>
              <li>
                <strong className="font-medium text-ink-primary">Delete cloud files:</strong> Delete
                the <code className="text-ink-primary">/Apps/Whipleash/</code> folder in Dropbox or
                OneDrive, the <code className="text-ink-primary">/Whipleash/</code> folder in Google
                Drive, or your configured folder/prefix on your WebDAV server or S3 bucket directly.
              </li>
              <li>
                <strong className="font-medium text-ink-primary">Clear local device data:</strong>{' '}
                Clear site data for this domain in your browser settings (export a local backup
                first if you want to keep a copy).
              </li>
            </ul>
          </section>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-5 text-xs text-ink-secondary">
          <span>Whipleash · Open-Source Local-First Songbook</span>
          <div className="flex items-center gap-3">
            <Link
              to="/terms"
              className="inline-flex min-h-[44px] items-center px-1 text-accent hover:opacity-80 fine-md:min-h-[32px]"
            >
              Terms of Use
            </Link>
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center px-1 text-ink-primary hover:text-accent fine-md:min-h-[32px]"
            >
              Return to App
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default PrivacyPage;
