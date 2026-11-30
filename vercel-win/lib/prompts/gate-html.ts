export function gatePageHtml(error = '') {
  const message = escapeHtml(error);
  const errorBlock = message
    ? `<p class="error" role="alert">${message}</p>`
    : '<p class="error" role="alert" hidden></p>';
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>學員專區｜WIN講師班 指令包</title>
<style>
  :root{
    --navy:#13203f; --navy-2:#1c2c55; --blue:#2f6be0; --blue-soft:#e8effc;
    --ink:#1b2233; --muted:#5d6678; --line:#e3e7ef; --bg:#f6f8fb; --card:#fff;
  }
  *{box-sizing:border-box}
  body{margin:0; font-family:-apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif;
       color:var(--ink); background:var(--bg); line-height:1.7; -webkit-text-size-adjust:100%}
  header.hero{background:var(--navy); color:#fff; padding:44px 0 36px}
  .wrap{max-width:820px; margin:0 auto; padding:0 18px}
  .eyebrow{font-size:13px; letter-spacing:.08em; color:#9db8f5; margin:0 0 10px}
  .hero h1{font-family:"Songti TC","Noto Serif TC",serif; font-size:clamp(26px,6vw,38px); line-height:1.3; margin:0 0 12px}
  .hero p{margin:0; color:#d6def0; font-size:15px}
  main{padding:28px 0 48px}
  .card{background:var(--card); border:1px solid var(--line); border-radius:14px; padding:22px 20px; max-width:480px}
  label{display:block; font-weight:600; color:var(--navy); margin-bottom:8px}
  input[type=password],input[type=text]{
    width:100%; font:inherit; font-size:16px; padding:11px 12px; border:1px solid var(--line);
    border-radius:10px; background:#fff; color:var(--ink);
  }
  input:focus{outline:none; border-color:var(--blue); box-shadow:0 0 0 3px var(--blue-soft)}
  button{
    appearance:none; border:none; cursor:pointer; font:inherit; font-size:15px; font-weight:600;
    background:var(--blue); color:#fff; padding:11px 16px; border-radius:10px; width:100%; margin-top:14px;
  }
  button:hover{background:#2459c4}
  button:focus-visible{outline:3px solid #9db8f5; outline-offset:2px}
  button:disabled{opacity:.7; cursor:wait}
  .error{color:#b42318; margin:12px 0 0; font-size:14.5px}
  .error[hidden]{display:none}
  .hint{color:var(--muted); font-size:14px; margin:16px 0 0}
</style>
</head>
<body>
<header class="hero">
  <div class="wrap">
    <p class="eyebrow">WIN講師班｜前導課見面禮</p>
    <h1>學員專區</h1>
    <p>請輸入通行碼，開啟《一核心三提案的 AI 指令包》。</p>
  </div>
</header>
<main class="wrap">
  <form class="card" id="gate" method="post" action="/api/prompts/unlock" autocomplete="off">
    <label for="code">通行碼</label>
    <input id="code" name="code" type="password" required inputmode="text" autocapitalize="off" spellcheck="false" autofocus>
    ${errorBlock}
    <button type="submit">進入指令包</button>
    <p class="hint">這份指令包是給 WIN 講師班學員使用的。通行碼請向課程團隊索取。</p>
  </form>
</main>
<script>
(function(){
  var form = document.getElementById('gate');
  var input = document.getElementById('code');
  var error = form.querySelector('.error');
  var button = form.querySelector('button');
  form.addEventListener('submit', function(event){
    event.preventDefault();
    var code = (input.value || '').trim();
    if (!code) {
      error.hidden = false;
      error.textContent = '請輸入通行碼。';
      return;
    }
    button.disabled = true;
    fetch('/api/prompts/unlock', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ code: code })
    }).then(function(res){ return res.json().then(function(data){ return { res: res, data: data }; }); })
      .then(function(result){
        if (result.data && result.data.ok) {
          window.location.reload();
          return;
        }
        button.disabled = false;
        error.hidden = false;
        error.textContent = (result.data && result.data.error) || '通行碼不正確。';
      })
      .catch(function(){
        button.disabled = false;
        error.hidden = false;
        error.textContent = '暫時無法登入，請稍後再試。';
      });
  });
})();
</script>
</body>
</html>
`;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
