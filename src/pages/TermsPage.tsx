import { Link } from 'react-router-dom';
import { ArrowLeft, Scale } from 'lucide-react';

export function TermsPage() {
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
              <Scale className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-zinc-50">
                Terms of Use
              </h1>
              <p className="text-xs text-zinc-400">
                Whipleash · Open-Source Software (GNU AGPLv3)
              </p>
            </div>
          </div>
        </header>

        <main className="space-y-6 text-sm leading-relaxed text-zinc-300">
          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              1. Open-Source License &amp; &ldquo;As-Is&rdquo; Disclaimer
            </h2>
            <p>
              Whipleash is free, open-source software licensed under the{' '}
              <strong className="font-medium text-zinc-100">
                GNU Affero General Public License v3.0 (AGPLv3)
              </strong>
              . The application is provided &ldquo;AS IS&rdquo;, without warranty of any kind,
              express or implied, including but not limited to merchantability, fitness for a
              particular purpose, or non-infringement.
            </p>
            <p>
              In no event shall the authors or copyright holders be liable for any claim, damages,
              data loss, or other liability arising from your use of the software.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              2. Local Storage, Personal Cloud &amp; Backups
            </h2>
            <p>
              Whipleash stores your songbook locally in your browser and optionally syncs directly
              to your own personal cloud storage account (such as Dropbox or Google Drive).
              Whipleash does not host, monitor, or maintain backups of your files.
            </p>
            <p>
              You are solely responsible for maintaining backups of your repertoire—especially before
              clearing browser site data, switching devices, or performing software updates—and for
              complying with your chosen cloud provider&apos;s terms of service and storage quotas.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              3. User Content &amp; Copyright Responsibility
            </h2>
            <p>
              You retain full ownership of all original material you author inside Whipleash. You
              are solely responsible for ensuring that any sheet music, PDFs, tablature, Guitar Pro
              files, lyrics, or audio recordings you upload, import, sync, or share through
              Whipleash comply with applicable copyright laws and licenses.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-zinc-100">
              4. Third-Party Services
            </h2>
            <p>
              Optional integrations with third-party services (Dropbox, Google Drive, YouTube) are
              governed by those providers&apos; respective terms and policies. Availability of
              third-party APIs is outside Whipleash&apos;s control, while local offline use of
              Whipleash remains independent of any external service.
            </p>
          </section>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 pt-5 text-xs text-zinc-400">
          <span>Whipleash · GNU AGPLv3</span>
          <div className="flex items-center gap-4">
            <Link to="/privacy" className="text-amber-400 hover:text-amber-300">
              Privacy Policy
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

export default TermsPage;
