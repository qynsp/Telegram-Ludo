import { useEffect, useState } from 'react';
import { PlayerApp } from './components/PlayerApp.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';

export default function App() {
  const [route, setRoute] = useState<'player' | 'admin'>(() =>
    window.location.pathname.startsWith('/admin') ? 'admin' : 'player'
  );

  useEffect(() => {
    const onPopState = () => {
      setRoute(window.location.pathname.startsWith('/admin') ? 'admin' : 'player');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (target: 'player' | 'admin') => {
    const nextPath = target === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setRoute(target);
  };

  if (route === 'admin') {
    return <AdminDashboard onBackToApp={() => navigate('player')} />;
  }

  return <PlayerApp onNavigateAdmin={() => navigate('admin')} />;
}
