// Placeholder routes for screens owned by teammates. Replace each import in
// App.tsx with the real page when it lands.
export default function Placeholder({ title, owner }: { title: string; owner: string }) {
  return (
    <div style={{ padding: 24 }}>
      <h3>{title}</h3>
      <p style={{ color: "#666" }}>Screen owned by {owner}. Not merged yet.</p>
    </div>
  );
}
