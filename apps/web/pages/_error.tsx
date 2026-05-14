/**
 * Custom _error page for the Pages Router error boundary.
 * Kept minimal (no styled-jsx) to avoid React instance conflicts
 * in the monorepo where root React differs from the web workspace React.
 */
import type { NextPageContext } from 'next';

interface ErrorProps {
  statusCode?: number;
}

export default function Error({ statusCode }: ErrorProps) {
  return (
    <main style={{
      background: '#071a14', color: '#e6fff4', fontFamily: 'sans-serif',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      minHeight: '100vh', margin: 0,
    }}>
      <div style={{ textAlign: 'center' }}>
        <h1 style={{ fontSize: '4rem', margin: '0 0 1rem' }}>{statusCode ?? '?'}</h1>
        <p style={{ color: '#b7f7d6' }}>
          {statusCode === 404 ? 'Page not found.' : 'An error occurred.'}
        </p>
        <a href="/" style={{ color: '#34d399' }}>← Home</a>
      </div>
    </main>
  );
}

Error.getInitialProps = ({ res, err }: NextPageContext) => {
  const statusCode = res ? res.statusCode : err ? (err as any).statusCode : 404;
  return { statusCode };
};
