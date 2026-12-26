import { Link } from 'react-router-dom';
import { ArrowLeft, Scale } from 'lucide-react';

export function TermsPage() {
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
            className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Whipleash</span>
          </Link>

          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-surface-1 text-accent">
              <Scale className="h-5 w-5" />
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink-primary">
                Terms of Use
              </h1>
              <p className="text-xs text-ink-secondary">
                Whipleash · Open-Source Software (GNU AGPLv3)
              </p>
            </div>
          </div>
        </header>

        <main className="space-y-6 text-sm leading-relaxed text-ink-secondary">
          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
              1. Open-Source License &amp; &ldquo;As-Is&rdquo; Disclaimer
            </h2>
            <p>
              Whipleash is free, open-source software licensed under the{' '}
              <strong className="font-medium text-ink-primary">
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
            <h2 className="text-base font-semibold text-ink-primary">
              2. Local Storage, Personal Cloud &amp; Backups
            </h2>
            <p>
              Whipleash stores your songbook locally in your browser and optionally syncs directly
              to your own personal cloud storage or self-hosted server (such as Dropbox, Google
              Drive, Microsoft OneDrive, WebDAV, or S3-compatible storage). Whipleash does not host,
              monitor, or maintain backups of your files.
            </p>
            <p>
              You are solely responsible for maintaining backups of your repertoire, especially
              before clearing browser site data, switching devices, or performing software updates,
              and for complying with your chosen cloud provider&apos;s terms of service and storage
              quotas.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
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
            <h2 className="text-base font-semibold text-ink-primary">
              4. External On-Device Runtime Models
            </h2>
            <p>
              Optional on-device features such as{' '}
              <strong className="font-medium text-ink-primary">Audio to Tab</strong> and desktop{' '}
              <strong className="font-medium text-ink-primary">Mix stems</strong> download neural
              model weights on demand from{' '}
              <code className="text-ink-primary">models.whipleash.app</code>. These weights are
              hosted separately from the AGPL-3.0-only Whipleash application source code. Certain
              externally hosted model weights are licensed by their respective authors under{' '}
              <strong className="font-medium text-ink-primary">CC BY-NC 4.0</strong> or{' '}
              <strong className="font-medium text-ink-primary">CC BY-NC-SA 4.0</strong> strictly
              for free, non-commercial personal use. By downloading or using those on-device models,
              you agree to comply with their respective license terms and attribution notices listed
              in <code className="text-ink-primary">THIRD_PARTY_NOTICES.md</code>.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-semibold text-ink-primary">
              5. Third-Party Services &amp; Metadata Lookups
            </h2>
            <p>
              Optional integrations with third-party services (Dropbox, Google Drive, Microsoft
              OneDrive, YouTube, your chosen WebDAV / S3 host, and on-demand Song Info Template
              Search / Auto-Fill lookups via the iTunes Search API and LRCLIB) are governed by those
              providers&apos; respective terms and policies. Availability of third-party APIs and
              metadata catalogs is outside Whipleash&apos;s control, while local offline use of
              Whipleash remains independent of any external service.
            </p>
          </section>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-5 text-xs text-ink-secondary">
          <span>Whipleash · GNU AGPLv3</span>
          <div className="flex items-center gap-4">
            <Link to="/privacy" className="text-accent hover:opacity-80">
              Privacy Policy
            </Link>
            <Link to="/" className="text-ink-primary hover:text-accent">
              Return to App
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default TermsPage;
