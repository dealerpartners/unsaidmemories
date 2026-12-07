'use client';

/**
 * The Unsaid Studio (Perplexity build) embedded in the admin shell.
 * The studio is a standalone bundle served at unsaidmemories.com/studio;
 * this renders it full-bleed inside the Design Studio screen so clicking
 * the T-shirt in the Global Icon rail opens the new studio, not the old
 * canvas. The bundle calls /api/studio/publish on its own origin, which
 * is where that endpoint lives.
 */
export function StudioEmbed() {
  return (
    <iframe
      src="https://unsaidmemories.com/studio"
      title="Unsaid Studio"
      style={{
        width: '100%',
        height: '100%',
        minHeight: 'calc(100vh - 120px)',
        border: 0,
        display: 'block',
        background: '#fff',
      }}
    />
  );
}
