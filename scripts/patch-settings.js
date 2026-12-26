const fs=require('fs');
const p='Frontend/src/pages/Settings.tsx';
let s=fs.readFileSync(p,'utf8');

const old = `import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import TokenManagement from '../components/TokenManagement';

type Backup = { fileName: string; file: string; size: number; createdAt: string };

export default function Settings() {
  const [tab, setTab] = useState<
    'profile' | 'users' | 'tokens' | 'webhook' | 'controller' | 'storage' | 'security' | 'system'
  >('profile');

  const [user, setUser] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [retention, setRetention] = useState<any>(null);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [me, retention, backups, health] = await Promise.all([
        api<any>('/api/v1/auth/me'),
        api<any>('/api/v1/system/retention/status'),
        api<{ items: Backup[] }>('/api/v1/system/backup/list'),
        api<any>('/api/v1/health')
      ]);
      setUser(me.user);
      setRetention(retention);
      setBackups(backups.items);
      setHealth(health);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);`;

const neu = `import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import TokenManagement from '../components/TokenManagement';

type Backup = { fileName: string; file: string; size: number; createdAt: string };

export default function Settings() {
  const [tab, setTab] = useState<
    'profile' | 'users' | 'tokens' | 'webhook' | 'controller' | 'storage' | 'security' | 'system'
  >('profile');

  const [user, setUser] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [retention, setRetention] = useState<any>(null);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // profil & password
  const [profileName, setProfileName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [me, healthRes] = await Promise.all([
        api<any>('/api/v1/auth/me'),
        api<any>('/api/v1/health'),
      ]);
      setUser(me.user);
      setProfileName(me.user?.name || '');
      setProfileEmail(me.user?.email || '');
      setHealth(healthRes);

      if (me.user?.role === 'admin') {
        const [retentionRes, backupsRes] = await Promise.all([
          api<any>('/api/v1/system/retention/status'),
          api<{ items: Backup[] }>('/api/v1/system/backup/list'),
        ]);
        setRetention(retentionRes);
        setBackups(backupsRes.items);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileErr(null);
    setProfileMsg(null);
    try {
      const res = await api<{ item: any }>('/api/v1/auth/me', {
        method: 'PUT',
        body: JSON.stringify({ name: profileName, email: profileEmail }),
      });
      setUser((u: any) => ({ ...u, ...res.item }));
      setProfileMsg('Profil berhasil disimpan.');
    } catch (err: any) {
      setProfileErr(err.message);
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setPassErr(null);
    setPassMsg(null);
    if (newPassword.length < 6) return setPassErr('Password baru minimal 6 karakter.');
    if (newPassword !== confirmPassword) return setPassErr('Konfirmasi password tidak sama.');
    setSavingPass(true);
    try {
      const res = await api<{ message: string }>('/api/v1/auth/me/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setPassMsg(res.message || 'Password berhasil disimpan.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      // user yang tadinya Google-only sekarang punya password
      setUser((u: any) => ({ ...u, hasPassword: true }));
    } catch (err: any) {
      setPassErr(err.message);
    } finally {
      setSavingPass(false);
    }
  }`;

if(!s.includes(old)){ console.error('NOT FOUND'); process.exit(2); }
fs.writeFileSync(p, s.replace(old, neu));
console.log('ok');