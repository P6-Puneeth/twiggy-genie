'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, type Profile } from '@/components/api';
import { Genie } from '@/components/genie';
import { Welcome } from '@/components/welcome';

export default function Home() {
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const load = useCallback(() => api<Profile>('/api/me').then(setProfile, () => setProfile(null)), []);
  useEffect(() => { void load(); }, [load]);

  if (profile === undefined) return <main className="loading">Opening the kitchen…</main>;
  if (!profile) return <Welcome onIn={load} />;
  return <Genie profile={profile} onProfile={setProfile} onOut={() => setProfile(null)} />;
}
