import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import Landing from './pages/Landing';
import Dashboard from './pages/Dashboard';
import Messages from './pages/Messages';
import Blast from './pages/Blast';
import AutoReply from './pages/AutoReply';
import Jobs from './pages/Jobs';
import Logs from './pages/Logs';
import Settings from './pages/Settings';
import ApiDocs from './pages/ApiDocs';
import Quota from './pages/Quota';
import Users from './pages/Users';
import Login from './pages/Login';
import Register from './pages/Register';

function RequireAuth({ children }: { children: ReactNode }) {
  const token = localStorage.getItem('wa-manager-token');
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route path="/app" element={<Dashboard />} />
          <Route path="/app/messages" element={<Messages />} />
          <Route path="/app/blast" element={<Blast />} />
          <Route path="/app/auto-reply" element={<AutoReply />} />
          <Route path="/app/jobs" element={<Jobs />} />
          <Route path="/app/logs" element={<Logs />} />
          <Route path="/app/settings" element={<Settings />} />
          <Route path="/app/api-docs" element={<ApiDocs />} />
          <Route path="/app/quota" element={<Quota />} />
          <Route path="/app/users" element={<Users />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
