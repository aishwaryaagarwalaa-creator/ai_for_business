/* Unwind GTM — Agent Utilities
   Gate 1: Email capture (before first run)
   Gate 2: Let's Talk (after AGENT_LIMIT runs) */

const AGENT_LIMIT = 2;
const STORAGE_KEY  = 'unwind_agent_runs';
const EMAIL_KEY    = 'unwind_email';
const CAL_URL      = 'https://calendar.google.com/calendar/appointments/schedules/AcZssZ3AurLuvkHXNd3FBGWGJubdrCPOlhB3ar2FInAa_FxU3SxOqA2PQtyWo1iGWGouqOGQfkr8aJpK';

/* ── State helpers ── */
function getRunCount()    { return parseInt(localStorage.getItem(STORAGE_KEY) || '0'); }
function incrementRuns()  { const n = getRunCount()+1; localStorage.setItem(STORAGE_KEY,n); return n; }
function runsLeft()       { return Math.max(0, AGENT_LIMIT - getRunCount()); }
function isEmailCaptured(){ return !!localStorage.getItem(EMAIL_KEY); }

/* Gate check: true if email not yet given OR run limit reached */
function isGated() {
  return !isEmailCaptured() || getRunCount() >= AGENT_LIMIT;
}

/* Show the right modal depending on what's missing */
function showGateModal() {
  if (!isEmailCaptured()) {
    document.getElementById('emailModal').style.display = 'flex';
  } else {
    document.getElementById('letsCallModal').style.display = 'flex';
  }
}

function updateRunBadge() {
  document.querySelectorAll('#runBadge,#runBadge2').forEach(badge => {
    if (!badge) return;
    if (!isEmailCaptured()) {
      badge.textContent = 'Enter email to run';
      badge.style.color = 'var(--blue)';
    } else {
      const left = runsLeft();
      badge.textContent = left <= 0 ? 'Free runs used' : left === 1 ? '1 free run left' : `${left} free runs left`;
      badge.style.color = left <= 1 ? 'var(--orange)' : 'var(--muted)';
    }
  });
}

/* ── API call ── */
async function callClaude(system, userMsg) {
  const res = await fetch('/.netlify/functions/claude-proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1500,
      system,
      messages: [{ role: 'user', content: userMsg }]
    })
  });
  if (!res.ok) throw new Error('API error — please try again.');
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'API error');
  return data.content[0].text;
}

/* ── Output formatter ── */
function formatOutput(text) {
  return text
    .replace(/^### (.+)$/gm,'<h3>$1</h3>')
    .replace(/^## (.+)$/gm,'<h2>$1</h2>')
    .replace(/^# (.+)$/gm,'<h1>$1</h1>')
    .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
    .replace(/^- (.+)$/gm,'<li>$1</li>')
    .replace(/(<li>.*<\/li>\n?)+/g,'<ul>$&</ul>')
    .replace(/\n\n/g,'</p><p>')
    .trim();
}

/* ── Submit email to Netlify Forms ── */
async function submitEmailToNetlify(email, phone) {
  // Primary: HubSpot CRM
  try {
    await fetch("/.netlify/functions/hubspot-capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, phone: phone || "" })
    });
  } catch(e) { /* silent */ }

  // Backup: Netlify Forms
  try {
    const body = new URLSearchParams({
      'form-name': 'agent-leads',
      'email': email,
      'phone': phone || ''
    });
    await fetch('/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  } catch(e) { /* silent — don't block UX if form submit fails */ }
}

/* ── Inject modals on page load ── */
document.addEventListener('DOMContentLoaded', () => {

  /* ── EMAIL CAPTURE MODAL ── */
  const emailModal = document.createElement('div');
  emailModal.id = 'emailModal';
  emailModal.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(13,27,62,0.75);z-index:9999;align-items:center;justify-content:center;padding:1rem';
  emailModal.innerHTML = `
    <div style="background:white;border-radius:18px;padding:2.5rem;max-width:440px;width:100%;box-shadow:0 24px 64px rgba(0,0,0,0.2);text-align:center">
      <div style="width:52px;height:52px;background:var(--light-blue);border-radius:14px;display:flex;align-items:center;justify-content:center;margin:0 auto 1.25rem;font-size:1.5rem">🤖</div>
      <h2 style="font-family:'Sora',sans-serif;font-size:1.35rem;font-weight:800;color:#0D1B3E;margin-bottom:0.5rem">Get free access to all 8 AI agents</h2>
      <p style="color:#4B5A7A;font-size:0.875rem;line-height:1.65;margin-bottom:1.5rem">Enter your details below — you'll get instant access and we may follow up with GTM insights worth your time.</p>
      <div style="text-align:left;margin-bottom:0.75rem">
        <label style="display:block;font-size:0.8rem;font-weight:600;color:#0D1B3E;margin-bottom:0.3rem">Work email <span style="color:#F97316">*</span></label>
        <input id="emailInput" type="email" placeholder="you@company.com" required
          style="width:100%;padding:11px 14px;border:1.5px solid #E2E8F8;border-radius:8px;font-size:0.9rem;font-family:inherit;outline:none;transition:border 0.2s"
          onfocus="this.style.borderColor='#1A56DB'" onblur="this.style.borderColor='#E2E8F8'">
        <div id="emailError" style="color:#E05A2B;font-size:0.75rem;margin-top:0.3rem;display:none">Please enter a valid email address.</div>
      </div>
      <div style="text-align:left;margin-bottom:1.25rem">
        <label style="display:block;font-size:0.8rem;font-weight:600;color:#0D1B3E;margin-bottom:0.3rem">Phone number <span style="color:#8595B4;font-weight:400">(optional)</span></label>
        <input id="phoneInput" type="tel" placeholder="+44 7700 000000"
          style="width:100%;padding:11px 14px;border:1.5px solid #E2E8F8;border-radius:8px;font-size:0.9rem;font-family:inherit;outline:none;transition:border 0.2s"
          onfocus="this.style.borderColor='#1A56DB'" onblur="this.style.borderColor='#E2E8F8'">
      </div>
      <button onclick="submitEmailGate()"
        style="width:100%;background:#F97316;color:white;border:none;border-radius:8px;padding:14px;font-size:0.95rem;font-weight:700;cursor:pointer;font-family:inherit;transition:background 0.2s"
        onmouseover="this.style.background='#ea6c0a'" onmouseout="this.style.background='#F97316'">
        Get Free Access →
      </button>
      <p style="font-size:0.72rem;color:#8595B4;margin-top:0.75rem">No spam. We'll never share your details.</p>
    </div>`;
  document.body.appendChild(emailModal);

  /* ── LET'S TALK MODAL ── */
  const callModal = document.createElement('div');
  callModal.id = 'letsCallModal';
  callModal.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(13,27,62,0.75);z-index:9999;align-items:center;justify-content:center;padding:1rem';
  callModal.innerHTML = `
    <div style="background:white;border-radius:18px;padding:2.5rem;max-width:460px;width:100%;text-align:center;box-shadow:0 24px 64px rgba(0,0,0,0.2)">
      <div style="font-size:2.5rem;margin-bottom:1rem">🎯</div>
      <h2 style="font-family:'Sora',sans-serif;font-size:1.4rem;font-weight:800;color:#0D1B3E;margin-bottom:0.75rem">That was just a glimpse.</h2>
      <p style="color:#4B5A7A;font-size:0.9rem;line-height:1.7;margin-bottom:1.5rem">Built into your CRM, tuned to your business, and running on your real data — this is the kind of leverage that changes how your revenue team operates day to day. Let's talk about what that could look like for you.</p>
      <a href="${CAL_URL}" target="_blank" rel="noopener"
        style="display:block;background:#F97316;color:white;padding:14px 32px;border-radius:8px;font-weight:700;font-size:0.95rem;text-decoration:none;margin-bottom:0.75rem">
        Let's Talk →
      </a>
      <button onclick="document.getElementById('letsCallModal').style.display='none'"
        style="background:none;border:none;color:#8595B4;font-size:0.82rem;cursor:pointer;padding:4px">
        Close
      </button>
    </div>`;
  document.body.appendChild(callModal);

  updateRunBadge();
});

/* ── Handle email form submission ── */
function submitEmailGate() {
  const emailEl = document.getElementById('emailInput');
  const phoneEl = document.getElementById('phoneInput');
  const errorEl = document.getElementById('emailError');
  const email = emailEl.value.trim();
  const phone = phoneEl.value.trim();

  /* Validate email */
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errorEl.style.display = 'block';
    emailEl.style.borderColor = '#E05A2B';
    emailEl.focus();
    return;
  }

  /* Store locally */
  localStorage.setItem(EMAIL_KEY, email);
  if (phone) localStorage.setItem('unwind_phone', phone);

  /* Submit to Netlify Forms (fire and forget) */
  submitEmailToNetlify(email, phone);

  /* Close modal */
  document.getElementById('emailModal').style.display = 'none';

  /* Update badge to show run count */
  updateRunBadge();
}
