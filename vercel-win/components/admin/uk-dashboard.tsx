import type { Us3Report } from '../../lib/admin/us3';
import { HorizontalBreakdown, JourneyPathVisual, TrafficTrendChart, journeyFromCounts } from './analytics-visuals';

function percent(part: number, total: number) {
  return total ? Math.round((part / total) * 100) : 0;
}

/** 英國（uk2027 劍橋頁）。報名走 Jotform 一對一諮詢，這裡記得到的是「點預約諮詢」；
 *  填完表單的筆數在 Google Sheet「英國一對一諮詢_Jotform」。 */
export default function UkDashboard({ report }: { report: Us3Report }) {
  const rangeLabel = report.days === 1 ? '最近 24 小時' : `最近 ${report.days} 天`;
  const visits = report.kpis.visits;
  const clicks = report.kpis.applyClicks;
  return (
    <main className="admin-page analytics-page">
      <header className="admin-page-header split">
        <div>
          <p className="admin-eyebrow">英國</p>
          <h1>流量與諮詢</h1>
          <p>劍橋頁的進站與「預約一對一諮詢」點擊。填完諮詢表單的人數請看 Google Sheet。</p>
          <p className="analytics-period-caption">統計期間：{report.periodCaption}（台北時間）</p>
        </div>
        <nav className="analytics-range" aria-label="統計區間">
          {([1, 7, 30] as const).map(days => (
            <a key={days} className={report.days === days ? 'active' : ''} href={`/admin/uk?range=${days}`}>
              {days === 1 ? '24 小時' : `${days} 天`}
            </a>
          ))}
        </nav>
      </header>

      {report.unavailable ? (
        <p className="analytics-inline-empty">目前沒有可顯示的資料。</p>
      ) : (
      <>
      <section className="analytics-kpis" aria-label="英國摘要">
        <article>
          <span>造訪次數</span>
          <strong>{visits}</strong>
          <small>{report.kpis.visitors} 位不重複訪客</small>
        </article>
        <article>
          <span>點預約諮詢</span>
          <strong>{clicks}</strong>
          <small>{report.kpis.applyVisitors} 位訪客點過</small>
        </article>
        <article>
          <span>點擊率</span>
          <strong>{percent(clicks, visits)}%</strong>
          <small>點預約諮詢 ÷ 造訪</small>
        </article>
        <article>
          <span>名單</span>
          <strong>{report.kpis.leads}</strong>
          <small>網站上直接留下的名單</small>
        </article>
        <article>
          <span>下一場通知</span>
          <strong>{report.kpis.waitlist}</strong>
          <small>留下聯絡方式</small>
        </article>
      </section>

      <section className="analytics-overview-grid">
        <div className="admin-panel analytics-trend-panel">
          <div className="admin-section-heading">
            <div>
              <h2>每天的進站與點擊</h2>
              <p>造訪、點預約諮詢、名單</p>
            </div>
            <span>{rangeLabel}</span>
          </div>
          <TrafficTrendChart
            points={report.trend.map(point => ({ label: point.label, visits: point.visits, formStarts: point.applyClicks, completions: point.formStarts }))}
            legend={{ visits: '造訪', forms: '點預約諮詢', completions: '名單', title: '英國每天的進站與點擊', description: '比較各日的造訪、點預約諮詢與名單。' }}
          />
        </div>
        <div className="admin-panel analytics-breakdown-panel">
          <div className="admin-section-heading"><div><h2>流量來源</h2><p>依廣告來源；沒有標記時用來路網站</p></div></div>
          <HorizontalBreakdown items={report.sources} total={visits} emptyLabel="這段時間還沒有進站紀錄。" />
          <div className="analytics-subsection-heading"><h3>頁面</h3><span>{visits} 次造訪</span></div>
          <HorizontalBreakdown items={report.pages} total={visits} emptyLabel="這段時間還沒有進站紀錄。" />
          <div className="analytics-subsection-heading"><h3>廣告版本</h3><span>utm_content</span></div>
          <HorizontalBreakdown items={report.variants} total={visits} emptyLabel="這段時間的進站沒有廣告版本。" />
        </div>
      </section>

      <section className="analytics-depth-grid">
        <div className="admin-panel analytics-funnel-panel">
          <div className="admin-section-heading">
            <div><h2>諮詢漏斗</h2><p>進站之後，有多少人點了「預約一對一諮詢」。</p></div>
            <span>{visits} 次造訪</span>
          </div>
          <JourneyPathVisual
            steps={journeyFromCounts([
              { label: '進站', count: visits },
              { label: '點預約諮詢', count: clicks },
            ])}
            outcomes={[
              { label: '點預約諮詢', value: clicks, rate: percent(clicks, visits), tone: 'conversion' },
              { label: '名單', value: report.kpis.leads, rate: percent(report.kpis.leads, visits), tone: 'contact' },
            ]}
          />
        </div>
        <div className="admin-panel">
          <div className="admin-section-heading"><div><h2>誰點了預約諮詢</h2><p>點擊時帶的廣告來源與版本</p></div></div>
          <HorizontalBreakdown items={report.applySources} total={clicks} emptyLabel="這段時間還沒有人點預約諮詢。" />
          <div className="analytics-subsection-heading"><h3>點擊的廣告版本</h3><span>utm_content</span></div>
          <HorizontalBreakdown items={report.applyVariants} total={clicks} emptyLabel="這段時間的點擊沒有廣告版本。" />
        </div>
      </section>

      <section className="admin-panel">
        <div className="admin-section-heading">
          <div><h2>有人點預約諮詢的日期</h2><p>只列出有點擊的日子。每天的造訪見上方圖表。</p></div>
          <span>{rangeLabel}</span>
        </div>
        {report.dailyApply.length ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr><th>日期</th><th>造訪</th><th>點預約諮詢</th></tr>
              </thead>
              <tbody>
                {report.dailyApply.map(row => (
                  <tr key={row.label}>
                    <td data-label="日期">{row.label}</td>
                    <td data-label="造訪">{row.visits}</td>
                    <td data-label="點預約諮詢">{row.clicks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="analytics-inline-empty">這段時間還沒有人點預約諮詢。點擊記錄從這版上線後才開始。</p>}
      </section>
      </>
      )}
    </main>
  );
}
