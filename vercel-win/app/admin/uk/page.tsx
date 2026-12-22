import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import AdminShell from '../../../components/admin/admin-shell';
import UkDashboard from '../../../components/admin/uk-dashboard';
import { isAdminAuthenticated } from '../../../lib/admin/session';
import { loadUs3Report, us3RangeDays } from '../../../lib/admin/us3';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: '流量與諮詢｜英國',
  robots: { index: false, follow: false },
};

export default async function UkAdminPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  if (!(await isAdminAuthenticated())) redirect('/admin');
  const params = await searchParams;
  const report = await loadUs3Report(us3RangeDays(params.range), Date.now(), 'uk');
  return (
    <AdminShell current="traffic" project="uk">
      <UkDashboard report={report} />
    </AdminShell>
  );
}
