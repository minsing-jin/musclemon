import Link from 'next/link';

export default function Home() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-start p-8">
      <div className="w-full max-w-md">
        <p className="text-xs font-bold tracking-widest uppercase text-[#6ee7b7] mb-3">
          Musclemon
        </p>
        <h1 className="text-3xl font-bold text-[#e6fff4] leading-tight mb-2">
          Welcome
        </h1>
        <p className="text-[#b7f7d6] mb-6">
          Your exercise-powered pet companion for AI coding sessions.
        </p>
        <nav className="flex gap-3 flex-wrap">
          <Link
            href="/dashboard"
            className="px-5 py-2.5 rounded-xl font-bold text-sm"
            style={{
              background:
                'linear-gradient(135deg, rgba(52,211,153,0.34), rgba(110,231,183,0.16))',
              border: '1px solid #34d399',
              color: '#04120c',
            }}
          >
            Dashboard
          </Link>
          <Link
            href="/friends"
            className="px-5 py-2.5 rounded-xl font-bold text-sm"
            style={{
              background: 'rgba(20, 50, 38, 0.6)',
              border: '1px solid rgba(148, 255, 194, 0.45)',
              color: '#e6fff4',
            }}
          >
            Friends
          </Link>
        </nav>
      </div>
    </main>
  );
}
