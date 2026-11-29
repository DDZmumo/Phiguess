const timeZone = 'Asia/Shanghai';
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const clockFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function showTime(id, value, approximate = false) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return;

  const time = document.createElement('time');
  time.dateTime = date.toISOString();
  const clock = document.createElement('span');
  clock.className = 'schedule__clock';
  clock.textContent = clockFormat.format(date);
  if (approximate) {
    const qualifier = document.createElement('span');
    qualifier.className = 'schedule__qualifier';
    qualifier.textContent = ' 左右';
    clock.append(qualifier);
  }
  const calendar = document.createElement('span');
  calendar.className = 'schedule__date';
  calendar.textContent = dateFormat.format(date);
  time.append(clock, calendar);
  document.getElementById(id).replaceChildren(time);
}

function showNotice(notice, preview) {
  if (!notice || typeof notice !== 'object') return;
  if (typeof notice.reason === 'string' && notice.reason.trim()) {
    document.getElementById('reason').textContent = notice.reason.trim();
  }
  showTime('starts-at', notice.startsAt);
  showTime('recovers-at', notice.estimatedRecoveryAt, true);
  document.getElementById('resume-note').hidden = !preview && notice.progressSaved !== true;
}

async function loadNotice() {
  const preview = new URLSearchParams(location.search).get('preview') === '1';
  document.getElementById('preview-label').hidden = !preview;
  try {
    const response = await fetch('/maintenance/notice.json', { cache: 'no-store' });
    if (response.ok) showNotice(await response.json(), preview);
  } catch {
    // The page still shows its default notice when the JSON is unavailable.
  }
}

async function loadFiling() {
  try {
    const response = await fetch('/maintenance/filing.json', { cache: 'no-store' });
    if (!response.ok) return;
    const filing = (await response.json())?.number;
    if (typeof filing !== 'string' || !filing.trim()) return;
    document.getElementById('filing-link').textContent = filing.trim();
    document.getElementById('filing-footer').hidden = false;
  } catch {
    // A build without a deployment filing number can serve the page without a footer.
  }
}

const groupLink = document.getElementById('group-number');
const copyButton = document.getElementById('copy-group');
const feedback = document.getElementById('copy-feedback');
let feedbackTimer;

function copyBySelection(number) {
  const field = document.createElement('textarea');
  field.value = number;
  field.readOnly = true;
  field.className = 'sr-only';
  field.tabIndex = -1;
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    copyButton.focus({ preventScroll: true });
  }
}

copyButton.addEventListener('click', async () => {
  const number = groupLink.textContent.trim();
  let copied;
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(number);
      copied = true;
    }
  } catch {
    // The original IP entry also supports copying over HTTP.
  }
  copied ??= copyBySelection(number);
  clearTimeout(feedbackTimer);
  copyButton.textContent = copied ? '已复制' : '复制失败';
  feedback.textContent = copied ? '已复制 QQ 群号' : '复制失败，请手动选中群号复制';
  feedbackTimer = setTimeout(() => {
    copyButton.textContent = '复制';
    feedback.textContent = '';
  }, 2400);
});

const meme = document.getElementById('maintenance-meme');
meme.addEventListener('error', () => { meme.closest('figure').hidden = true; });
if (meme.complete && !meme.naturalWidth) meme.closest('figure').hidden = true;

void loadNotice();
void loadFiling();
