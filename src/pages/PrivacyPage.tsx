import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';

export function PrivacyPage() {
  return (
    <div
      className="h-dvh w-full overflow-y-auto bg-[#09090b] text-zinc-100"
      style={{
        paddingTop: 'max(1.5rem, env(safe-area-inset-top))',
        paddingBottom: 'max(3rem, env(safe-area-inset-bottom))',
        paddingLeft: 'max(1rem, env(safe-area-inset-left))',
        paddingRight: 'max(1rem, env(safe-area-inset-right))',
      }}
    >
      <div className="mx-auto max-w-3xl space-y-8 px-2 sm:px-4">
        <header className="space-y-4 border-b border-zinc-800/80 pb-6">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Whipleash</span>
          </Link>

          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-800 bg-[#111113] text-amber-400">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
                Privacy Policy
              </h1>
              <p className="text-xs text-zinc-400">
                Whipleash · Local-First Songbook &amp; Setlist Manager
              </p>
            </div>
          </div>
        </header>

        <main className="space-y-6 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              1. Zero-Backend, Local-First Architecture
            </h2>
            <p>
              Whipleash is a static, client-side Progressive Web App (PWA) with{' '}
              <strong className="font-medium text-zinc-100">no Whipleash backend servers</strong>,
              no user accounts, no advertising SDKs, no telemetry, and no analytics tracking.
            </p>
            <p>
              All songs, folders, setlists, lyrics, tabs, PDFs, audio tracks, and attachments you
              create or import are stored directly on your device using your browser&apos;s local
              storage (<code className="text-zinc-200">IndexedDB</code>,{' '}
              <code className="text-zinc-200">localStorage</code>, and{' '}
              <code className="text-zinc-200">sessionStorage</code>). Your library never passes
              through any Whipleash-operated server.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              2. Optional Cloud Sync (You Control Your Cloud Storage)
            </h2>
            <p>
              Cloud sync is strictly optional. If you choose to connect a personal cloud storage
              provider, your browser communicates directly with that provider&apos;s official API
              over HTTPS using OAuth tokens stored solely in your browser.
            </p>

            <div className="space-y-3 rounded-xl border border-zinc-800/90 bg-[#111113] p-4 text-xs leading-relaxed text-zinc-300">
              <div>
                <h3 className="font-semibold text-zinc-100">Dropbox (PKCE App Folder)</h3>
                <p className="mt-1 text-zinc-400">
                  When connecting Dropbox, Whipleash uses OAuth 2.0 with PKCE scoped strictly to its
                  dedicated App Folder (<code className="text-zinc-200">/Apps/Whipleash/</code>).
                  Whipleash can only read and write files inside that folder and cannot access any
                  other files in your Dropbox account.
                </p>
              </div>

              <div className="border-t border-zinc-800/80 pt-3">
                <h3 className="font-semibold text-zinc-100">
                  Google Drive (<code className="text-zinc-200">drive.file</code> Scope &amp;
                  Limited Use)
                </h3>
                <p className="mt-1 text-zinc-400">
                  When connecting Google Drive, Whipleash requests only Google&apos;s
                  privacy-restricted <code className="text-zinc-200">drive.file</code> scope,
                  granting access exclusively to the <code className="text-zinc-200">/Whipleash/</code>{' '}
                  folder and files created by Whipleash itself. Whipleash cannot see, list, or
                  modify unrelated files in your Google Drive.
                </p>
                <p className="mt-2 text-zinc-400">
                  Whipleash&apos;s use and transfer to any other app of information received from
                  Google APIs adheres to the{' '}
                  <a
                    href="https://developers.google.com/terms/api-services-user-data-policy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-amber-400 underline decoration-amber-500/40 underline-offset-2 hover:text-amber-300"
                  >
                    Google API Services User Data Policy
                  </a>
                  , including the Limited Use requirements. Google Drive data is used solely to
                  sync your own songbook across your own devices and is never shared, sold, or used
                  for advertising or AI/ML model training.
                </p>
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              3. Embedded YouTube Videos
            </h2>
            <p>
              If you add a YouTube reference block to a song and are online, Whipleash embeds the
              video using YouTube&apos;s privacy-enhanced domain (
              <code className="text-zinc-200">youtube-nocookie.com</code>). Playing an embedded
              video is subject to YouTube&apos;s and Google&apos;s privacy policies. No YouTube
              requests are made unless a song contains a YouTube block.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              4. Disconnecting &amp; Deleting Your Data
            </h2>
            <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
              <li>
                <strong className="font-medium text-zinc-100">Disconnect cloud sync:</strong> Open{' '}
                <Link to="/settings" className="text-amber-400 underline underline-offset-2">
                  Settings
                </Link>{' '}
                and click <em>Disconnect</em> to revoke and clear active browser tokens. You can
                also revoke Whipleash&apos;s app permission at any time from your Google Account
                security settings or Dropbox Connected Apps page.
              </li>
              <li>
                <strong className="font-medium text-zinc-100">Delete cloud files:</strong> Delete
                the <code className="text-zinc-200">/Whipleash/</code> folder in Google Drive or{' '}
                <code className="text-zinc-200">/Apps/Whipleash/</code> in Dropbox directly from
                your cloud provider.
              </li>
              <li>
                <strong className="font-medium text-zinc-100">Clear local device data:</strong>{' '}
                Clear site data for this domain in your browser settings (export a local backup
                first if you want to keep a copy).
              </li>
            </ul>
          </section>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 pt-5 text-xs text-zinc-400">
          <span>Whipleash · Open-Source Local-First Songbook</span>
          <div className="flex items-center gap-4">
            <Link to="/terms" className="text-amber-400 hover:text-amber-300">
              Terms of Use
            </Link>
            <Link to="/" className="text-zinc-300 hover:text-zinc-100">
              Return to App
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default PrivacyPage;
