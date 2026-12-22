import UserManagement from '../components/UserManagement';

export default function Users() {
  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-4 sm:space-y-6">
      <header>
        <p className="text-sm text-muted">Admin</p>
        <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Users</h1>
        <p className="text-sm text-muted mt-1">
          Setujui pendaftar baru, kelola role & status, dan atur kuota blast/API tiap user.
        </p>
      </header>
      <UserManagement />
    </div>
  );
}
