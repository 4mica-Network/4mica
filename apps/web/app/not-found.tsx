import Shell from "@components/Shell";

export default function NotFound() {
  return (
    <Shell>
      <div className="flex min-h-screen flex-col items-center justify-center px-4 text-center">
        <h1 className="font-display font-semibold text-6xl text-ink-strong md:text-7xl">
          404
        </h1>
        <h2 className="mt-6 font-semibold text-2xl text-ink-strong md:text-3xl">
          Page not found
        </h2>
        <p className="mt-4 text-ink-muted text-lg md:text-xl">
          The page you are looking for does not exist or has moved.
        </p>
      </div>
    </Shell>
  );
}
