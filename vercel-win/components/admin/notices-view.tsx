'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  applyNoticeTemplate,
  NOTICE_TYPE_META,
  NOTICE_TYPES,
  STATUS_LABEL,
  type NoticeBoard,
  type NoticeDraft,
  type NoticeStatus,
  type NoticeType,
} from '../../lib/admin/notice-sessions';

const EMPTY: Record<NoticeType, NoticeDraft> = {
  class: { subject: '', body: '' },
  reminder: { subject: '', body: '' },
};

function statusText(status: NoticeStatus) {
  return <span className={status === 'bounced' ? 'notice-bounced' : status === 'complained' ? 'notice-complained' : undefined}>{STATUS_LABEL[status]}</span>;
}

async function readJson(response: Response) {
  const body = await response.json() as Record<string, unknown>;
  return { response, body };
}

export default function NoticesView({ initial }: { initial: NoticeBoard }) {
  const [board, setBoard] = useState(initial);
  const [type, setType] = useState<NoticeType>('class');
  const [drafts, setDrafts] = useState(initial.session?.notices || EMPTY);
  const [joinTarget, setJoinTarget] = useState(initial.session?.joinTarget || '');
  const [autoSend, setAutoSend] = useState(initial.session?.autoSend || false);
  const [previewName, setPreviewName] = useState('同學');
  const [testEmail, setTestEmail] = useState('');
  const [testName, setTestName] = useState('測試');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [dialog, setDialog] = useState<{ count: number; skipped: number } | null>(null);
  const [hookDialog, setHookDialog] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const session = board.session;
  const draft = drafts[type];

  useEffect(() => {
    if (!dialog && !hookDialog) return;
    cancelRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setDialog(null);
        setHookDialog(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, hookDialog]);

  function updateDraft(patch: Partial<NoticeDraft>) {
    setDrafts(current => ({ ...current, [type]: { ...current[type], ...patch } }));
  }

  async function loadSession(key: string) {
    setBusy('session');
    setError('');
    setMessage('');
    setDialog(null);
    try {
      const { response, body } = await readJson(await fetch(`/api/admin/class-notices?session=${encodeURIComponent(key)}`));
      const next = body as NoticeBoard;
      if (!next.session) throw new Error(typeof body.error === 'string' ? body.error : '無法讀取場次');
      if (!response.ok && !next.session) throw new Error(typeof body.error === 'string' ? body.error : '無法讀取場次');
      setBoard(next);
      setDrafts(next.session.notices);
      setJoinTarget(next.session.joinTarget);
      setAutoSend(next.session.autoSend);
      setType('class');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '無法讀取場次');
    } finally {
      setBusy('');
    }
  }

  function payload(extra: Record<string, unknown> = {}) {
    return {
      sessionCode: session?.key,
      noticeType: type,
      subject: draft.subject,
      body: draft.body,
      joinTarget,
      autoSend,
      ...extra,
    };
  }

  async function save() {
    if (!session) return;
    setBusy('save');
    setError('');
    setMessage('');
    try {
      const { response, body } = await readJson(await fetch('/api/admin/class-notices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionCode: session.key, joinTarget, autoSend, notices: drafts }),
      }));
      if (!response.ok || !body.ok) throw new Error(typeof body.error === 'string' ? body.error : '儲存失敗');
      const next = body.board as NoticeBoard | undefined;
      if (next?.session) {
        setBoard(next);
        setDrafts(next.session.notices);
        setJoinTarget(next.session.joinTarget);
        setAutoSend(next.session.autoSend);
      }
      setMessage(autoSend ? '已儲存。這場已開啟自動寄送。' : '已儲存。自動寄送仍是關閉，時間到不會寄出。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '儲存失敗');
    } finally {
      setBusy('');
    }
  }

  async function sendTest() {
    if (!session) return;
    if (!testEmail.trim()) {
      setError('請填寫測試信箱。');
      return;
    }
    setBusy('test');
    setError('');
    setMessage('');
    try {
      const { response, body } = await readJson(await fetch('/api/admin/send-class-notice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload({ mode: 'test', testEmail, testName })),
      }));
      if (!response.ok || body.ok === false) throw new Error(typeof body.error === 'string' ? body.error : '測試信寄出失敗');
      setMessage(`測試信已寄到 ${testEmail.trim()}。這不會算成已寄給學員。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '測試信寄出失敗');
    } finally {
      setBusy('');
    }
  }

  async function askSend() {
    if (!session) return;
    if (!joinTarget.trim()) {
      setError('請先填寫連結或地點。');
      return;
    }
    setBusy('count');
    setError('');
    setMessage('');
    try {
      const { response, body } = await readJson(await fetch('/api/admin/send-class-notice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload({ mode: 'send', confirm: false })),
      }));
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : '無法計算人數');
      setDialog({ count: Number(body.recipientCount || 0), skipped: Number(body.skippedCount || 0) });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '無法計算人數');
    } finally {
      setBusy('');
    }
  }

  async function confirmSend() {
    if (!session || !dialog || dialog.count < 1) return;
    setBusy('send');
    setError('');
    try {
      const { response, body } = await readJson(await fetch('/api/admin/send-class-notice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload({ mode: 'send', confirm: true })),
      }));
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : '寄送失敗');
      setDialog(null);
      const failed = Number(body.errorCount || 0);
      setMessage(`已寄出 ${Number(body.sentCount || 0)} 封。已寄過而略過 ${Number(body.skippedCount || 0)} 人。${failed ? `${failed} 封沒有寄出。` : ''}`);
      if (body.ok === false) setError('有部分信件沒有寄出，名單上仍會顯示未寄。');
      try {
        const { body: fresh } = await readJson(await fetch(`/api/admin/class-notices?session=${encodeURIComponent(session.key)}`));
        const next = fresh as NoticeBoard;
        if (next.session) setBoard(next);
      } catch { /* 寄出結果已顯示，名單稍後再重整。 */ }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '寄送失敗');
    } finally {
      setBusy('');
    }
  }

  function formatTaipei(iso: string | null) {
    if (!iso) return '';
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return '';
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(time);
  }

  async function enableHook(confirm = false) {
    setBusy(confirm ? 'hook-recreate' : 'hook');
    setError('');
    setMessage('');
    try {
      const { response, body } = await readJson(await fetch('/api/admin/resend-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm }),
      }));
      const hook = body.deliveryHook as NoticeBoard['deliveryHook'] | undefined;
      if (body.needsConfirm) {
        if (hook) setBoard(current => ({ ...current, deliveryHook: hook, webhookEnabled: hook.state === 'on' }));
        setHookDialog(true);
        return;
      }
      if (!response.ok || body.ok === false) throw new Error(typeof body.error === 'string' ? body.error : '無法啟用即時寄送狀態');
      if (hook) setBoard(current => ({ ...current, deliveryHook: hook, webhookEnabled: hook.state === 'on' }));
      setHookDialog(false);
      setMessage(hook?.state === 'on' ? '即時寄送狀態已啟用。簽章密鑰只留在伺服器。' : '已更新即時寄送狀態。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '無法啟用即時寄送狀態');
    } finally {
      setBusy('');
    }
  }

  async function refreshStatus() {
    if (!session) return;
    setBusy('refresh');
    setError('');
    setMessage('');
    try {
      const { response, body } = await readJson(await fetch('/api/admin/class-notices/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionCode: session.key }),
      }));
      if (!response.ok || !body.ok) throw new Error(typeof body.error === 'string' ? body.error : '無法更新狀態');
      const next = body.board as NoticeBoard | undefined;
      if (next?.session) setBoard(next);
      setMessage('已用已知的信件編號重新查詢狀態。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '無法更新狀態');
    } finally {
      setBusy('');
    }
  }

  const preview = applyNoticeTemplate(draft.body, previewName, joinTarget);
  const previewSubject = applyNoticeTemplate(draft.subject, previewName, joinTarget);
  const pending = board.recipients.filter(row => row.pending[type]).length;
  const joinLabel = session?.format === 'inperson' ? '上課地點' : 'Zoom／上課連結';

  return (
    <main className="admin-page notice-page">
      <header className="admin-page-header">
        <p className="admin-eyebrow">講師班</p>
        <h1>上課通知</h1>
        <p>選擇場次、確認名單，再寄出上課通知或開課前提醒。已寄過同一種通知的人會自動略過。</p>
      </header>

      {board.fixture ? <p className="admin-setup-banner"><span>本機預覽</span>這是假資料，不是正式報名名單，也不會寄信。</p> : null}
      {!board.mailConfigured ? <p className="admin-setup-banner"><span>尚未接上</span>還沒設定 RESEND_API_KEY，目前不能寄信，也不能手動查詢狀態。</p> : null}
      {!board.rosterSendEnabled ? <p className="admin-setup-banner"><span>預覽環境</span>這裡不會寄給學員。請到正式站操作。</p> : null}
      {board.error ? <p className="admin-alert error" role="alert">{board.error}</p> : null}
      {error ? <p className="admin-alert error" role="alert">{error}</p> : null}
      {message ? <p className="admin-setup-banner" role="status">{message}</p> : null}

      <section className="admin-panel notice-hook" aria-labelledby="hook-title">
        <div className="admin-section-heading">
          <div>
            <h2 id="hook-title">即時寄送狀態</h2>
            <p>用現有的寄信金鑰向 Resend 登記回報網址。簽章密鑰不會顯示在畫面上。</p>
          </div>
        </div>
        <p>狀態：<strong>{board.deliveryHook.state === 'on' ? '已啟用' : '未啟用'}</strong></p>
        {board.deliveryHook.webhookId ? <p>回報編號：{board.deliveryHook.webhookId}</p> : null}
        {board.deliveryHook.createdAt ? <p>建立時間：{formatTaipei(board.deliveryHook.createdAt)}（台北時間）</p> : null}
        <p className="notice-hint">回報網址：{board.deliveryHook.endpoint}</p>
        {board.deliveryHook.permissionDenied ? <p className="admin-alert error" role="alert">目前的寄信金鑰沒有建立回報網址的權限，按『重新整理狀態』仍可查詢</p> : null}
        {board.deliveryHook.state === 'missing-secret' ? <p>Resend 已有這個回報網址，但網站沒有簽章密鑰。重新建立會先刪除這個網址，再登記一次。</p> : null}
        {board.deliveryHook.state === 'off' && !board.deliveryHook.permissionDenied ? (
          <div className="notice-actions">
            <button type="button" className="admin-primary-button compact" onClick={() => enableHook(false)} disabled={Boolean(busy) || !board.mailConfigured}>
              {busy === 'hook' ? '登記中' : '啟用即時寄送狀態'}
            </button>
          </div>
        ) : null}
        {board.deliveryHook.state === 'missing-secret' && !board.deliveryHook.permissionDenied ? (
          <div className="notice-actions">
            <button type="button" className="admin-secondary-button" onClick={() => setHookDialog(true)} disabled={Boolean(busy) || !board.mailConfigured}>重新建立回報網址</button>
          </div>
        ) : null}
      </section>

      <section className="admin-panel">
        <div className="admin-section-heading">
          <div>
            <h2>通知內容</h2>
            <p>上課通知是前一天晚上 8 點，開課提醒是開課前 1 小時。自動寄送預設關閉，每一場都要自己打開。</p>
          </div>
        </div>
        <div className="notice-fields">
          <label className="admin-field">
            <span>場次</span>
            <select value={session?.key || ''} onChange={event => loadSession(event.target.value)} disabled={Boolean(busy)}>
              {board.sessions.map(item => <option key={item.key} value={item.key}>{item.option}</option>)}
            </select>
          </label>
          {session ? <p className="notice-session-label">{session.label}{session.legacyCount ? ` · 含 ${session.legacyCount} 個舊制代碼` : ''}</p> : null}
          <div className="notice-types" role="tablist" aria-label="通知類型">
            {NOTICE_TYPES.map(item => (
              <button key={item} type="button" role="tab" aria-selected={type === item} className={type === item ? 'active' : ''} onClick={() => setType(item)}>
                {NOTICE_TYPE_META[item].label}
                <small>{NOTICE_TYPE_META[item].hint}</small>
              </button>
            ))}
          </div>
        </div>

        {session ? (
          <div className="notice-editor">
            <div className="notice-form">
              <label className="admin-field">
                <span>主旨</span>
                <input value={draft.subject} maxLength={180} onChange={event => updateDraft({ subject: event.target.value })} />
              </label>
              <label className="admin-field">
                <span>{joinLabel}</span>
                <input value={joinTarget} maxLength={500} placeholder={session.format === 'inperson' ? '例如：台北市……' : '貼上 Zoom 或上課連結'} onChange={event => setJoinTarget(event.target.value)} />
              </label>
              <label className="admin-field">
                <span>內文</span>
                <textarea value={draft.body} maxLength={20000} onChange={event => updateDraft({ body: event.target.value })} />
              </label>
              <p className="notice-hint">{'{{name}} 會換成學員姓名，{{join}} 會換成上面的連結或地點。'}</p>
              <label className="notice-auto">
                <input type="checkbox" checked={autoSend} onChange={event => setAutoSend(event.target.checked)} />
                <span>啟用這場的自動寄送<span>時間到了才寄。兩種通知都要有內文，而且連結或地點不能空白。</span></span>
              </label>
              <div className="notice-actions">
                <button type="button" className="admin-secondary-button" onClick={() => updateDraft(session.defaults[type])} disabled={Boolean(busy)}>還原這個範本</button>
                <button type="button" className="admin-secondary-button" onClick={save} disabled={Boolean(busy)}>{busy === 'save' ? '儲存中' : '儲存設定'}</button>
              </div>
              <div className="notice-send">
                <label className="admin-field">
                  <span>測試信箱</span>
                  <input type="email" value={testEmail} autoComplete="email" placeholder="you@example.com" onChange={event => setTestEmail(event.target.value)} />
                </label>
                <label className="admin-field">
                  <span>測試信稱呼</span>
                  <input value={testName} maxLength={40} onChange={event => setTestName(event.target.value)} />
                </label>
                <div className="notice-actions">
                  <button type="button" className="admin-secondary-button" onClick={sendTest} disabled={Boolean(busy) || !board.mailConfigured}>{busy === 'test' ? '寄出中' : '寄測試信'}</button>
                  <button type="button" className="admin-primary-button compact" onClick={askSend} disabled={Boolean(busy) || !board.rosterSendEnabled || !board.mailConfigured || pending < 1}>
                    {busy === 'count' ? '計算中' : `寄給全部學員（${pending}）`}
                  </button>
                </div>
              </div>
            </div>
            <aside className="notice-preview-card">
              <div className="admin-section-heading">
                <div>
                  <h2>即時預覽</h2>
                  <p>還沒寄出。姓名只在畫面上代入。</p>
                </div>
              </div>
              <label className="admin-field">
                <span>預覽姓名</span>
                <input value={previewName} maxLength={40} onChange={event => setPreviewName(event.target.value)} />
              </label>
              <p className="notice-preview-subject">{previewSubject || '（尚未填寫主旨）'}</p>
              <pre className="notice-preview">{preview || '（尚未填寫內文）'}</pre>
            </aside>
          </div>
        ) : null}
      </section>

      <section className="admin-panel">
        <div className="admin-section-heading">
          <div>
            <h2>有效報名</h2>
            <p>已排除測試姓名、測試來源，以及另外指定的測試名字。同一個 Email 只留最新一筆。退信以紅色表示。</p>
          </div>
          <button type="button" className="admin-secondary-button" onClick={refreshStatus} disabled={Boolean(busy) || !board.mailConfigured || !session}>
            {busy === 'refresh' ? '查詢中' : '重新整理狀態'}
          </button>
        </div>
        <p className="notice-count">這場 {board.recipients.length} 人。目前這則通知待寄 {pending} 人。</p>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>姓名</th>
                <th>Email</th>
                <th>報名確認信</th>
                <th>上課通知</th>
                <th>開課提醒</th>
              </tr>
            </thead>
            <tbody>
              {board.recipients.length ? board.recipients.map(row => (
                <tr key={row.email}>
                  <td data-label="姓名">{row.name || '同學'}</td>
                  <td data-label="Email">{row.email}{row.invalid ? <span>信箱格式無法寄出</span> : null}</td>
                  <td data-label="報名確認信">{statusText(row.confirmation)}</td>
                  <td data-label="上課通知">{statusText(row.notices.class)}</td>
                  <td data-label="開課提醒">{statusText(row.notices.reminder)}</td>
                </tr>
              )) : (
                <tr><td className="admin-table-empty" colSpan={5}>這場目前沒有可通知的報名。</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {hookDialog ? (
        <div className="notice-modal" onClick={() => setHookDialog(false)}>
          <div className="notice-dialog" role="dialog" aria-modal="true" aria-labelledby="hook-confirm-title" onClick={event => event.stopPropagation()}>
            <h2 id="hook-confirm-title">重新建立回報網址</h2>
            <p>只會刪除網址完全相同的那一筆：{board.deliveryHook.endpoint}。其他回報網址不會動。</p>
            <div className="notice-actions">
              <button ref={cancelRef} type="button" className="admin-secondary-button" onClick={() => setHookDialog(false)}>取消</button>
              <button type="button" className="admin-primary-button compact" onClick={() => enableHook(true)} disabled={busy === 'hook-recreate'}>
                {busy === 'hook-recreate' ? '重建中' : '確認重建'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {dialog ? (
        <div className="notice-modal" onClick={() => setDialog(null)}>
          <div
            className="notice-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onClick={event => event.stopPropagation()}
          >
            <h2 id={titleId}>寄給全部學員</h2>
            <p>將寄出「{NOTICE_TYPE_META[type].label}」給 {dialog.count} 人。已寄過的 {dialog.skipped} 人會自動略過，不會重寄。</p>
            <div className="notice-actions">
              <button ref={cancelRef} type="button" className="admin-secondary-button" onClick={() => setDialog(null)}>取消</button>
              <button type="button" className="admin-primary-button compact" onClick={confirmSend} disabled={busy === 'send' || dialog.count < 1}>
                {busy === 'send' ? '寄出中' : '確認寄出'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
