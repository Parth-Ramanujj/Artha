/** The photo or video behind a link, so a wrong link is seen before the post is saved. */
export function MediaPreview({ url, video }: { url: string; video: boolean }) {
  if (!url) return null;
  if (video) {
    return (
      <video
        src={url}
        controls
        muted
        playsInline
        aria-label="Preview of the video"
        style={{ marginTop: '0.5rem', width: '100%', maxHeight: 240, borderRadius: 8 }}
      />
    );
  }
  return (
    <div style={{ marginTop: '0.5rem', maxHeight: 150, overflow: 'hidden', borderRadius: 8 }}>
      <img
        key={url}
        src={url}
        alt="Preview of the photo"
        style={{ width: '100%', maxHeight: 150, objectFit: 'cover' }}
        onError={e => {
          e.currentTarget.style.display = 'none';
        }}
      />
    </div>
  );
}
