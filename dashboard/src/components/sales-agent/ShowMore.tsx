/** Says when a list is not complete, and loads the rest. */
export function ShowMore({ shown, total, onMore }: { shown: number; total: number; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <div className="sa-toolbar">
      <span className="sa-muted" role="status">
        Showing {shown} of {total}
      </span>
      <button type="button" className="btn btn-secondary" onClick={onMore}>
        Show more
      </button>
    </div>
  );
}
