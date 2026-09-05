import { useEffect, useState } from 'react';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

type HealthStatus = {
  status: string;
  service: string;
  environment: string;
  timestamp: string;
};

function App() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API_URL}/api/health`)
      .then((res) => {
        if (!res.ok) throw new Error(`Backend responded with ${res.status}`);
        return res.json() as Promise<HealthStatus>;
      })
      .then(setHealth)
      .catch((err: Error) => setError(err.message));
  }, []);

  return (
    <main>
      <h1>BillingSoft</h1>
      {error && <p role="alert">Backend unreachable: {error}</p>}
      {!error && !health && <p>Checking backend status...</p>}
      {health && (
        <p>
          Backend status: <strong>{health.status}</strong> ({health.service}, {health.environment})
        </p>
      )}
    </main>
  );
}

export default App;
