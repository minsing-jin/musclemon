/**
 * Minimal custom _document for the Pages Router error boundary.
 * Excludes styled-jsx style collection (ServerStyleSheet) to avoid
 * React instance conflicts in the monorepo.
 */
import { Html, Head, Main, NextScript } from 'next/document';

export default function Document() {
  return (
    <Html lang="en">
      <Head />
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
