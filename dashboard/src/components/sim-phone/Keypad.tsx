const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

export function Keypad({ onKey }: { onKey: (key: string) => void }) {
  return (
    <div
      style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, maxWidth: 260, margin: '10px auto 0' }}
    >
      {KEYS.map(key => (
        <button
          key={key}
          type="button"
          className="btn-secondary"
          style={{ justifyContent: 'center', fontSize: 18, padding: '10px 0' }}
          onClick={() => onKey(key)}
        >
          {key}
        </button>
      ))}
    </div>
  );
}
