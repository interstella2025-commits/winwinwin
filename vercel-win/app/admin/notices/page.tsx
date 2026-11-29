import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import AdminShell from '../../../components/admin/admin-shell';
import NoticesView from '../../../components/admin/notices-view';
import { loadNoticeBoard } from '../../../lib/admin/class-notice';
import { isAdminAuthenticated } from '../../../lib/admin/session';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: '上課通知｜WIN 講師班後台',
  robots: { index: false, follow: false },
};

export default async function AdminNoticesPage({ searchParams }: { searchParams: Promise<{ session?: string }> }) {
  if (!(await isAdminAuthenticated())) redirect('/admin');
  const params = await searchParams;
  const board = await loadNoticeBoard(params.session);
  return (
    <AdminShell current="notices">
      <NoticesView initial={board} />
    </AdminShell>
  );
}
