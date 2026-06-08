(function(){
  const nav = `
  <nav class="nav-bar">
    <div class="nav-inner">
      <a href="/index.html" class="nav-logo">
        <span style="color:#0d1f3c;font-family:'DM Sans',sans-serif;font-weight:600">unwind</span><span style="color:#F97316;font-family:'DM Sans',sans-serif;font-weight:800">GTM</span>
        <span style="color:#4B5A7A;font-family:'DM Sans',sans-serif;font-weight:400;font-size:0.85rem;margin-left:0.5rem">/ AI for Business</span>
      </a>
      <div class="nav-links">
        <a href="/index.html" class="nav-link">All Agents</a>
        <a href="https://unwindgtm.com" class="nav-link" target="_blank" rel="noopener">unwindgtm.com ↗</a>
      </div>
    </div>
  </nav>
  <footer class="footer">
    <div class="footer-inner">
      <div class="footer-logo"><span style="color:#0d1f3c;font-family:'DM Sans',sans-serif;font-weight:600">unwind</span><span style="color:#F97316;font-family:'DM Sans',sans-serif;font-weight:800">GTM</span></div>
      <p style="color:#4B5A7A;font-size:0.8rem;margin-top:0.5rem">AI for Business — Agent Development Repo</p>
    </div>
  </footer>`;
  document.querySelector('.page-wrapper').insertAdjacentHTML('beforebegin', nav.split('</nav>')[0] + '</nav>');
  document.querySelector('.page-wrapper').insertAdjacentHTML('afterend', '<footer class="footer"><div class="footer-inner"><div class="footer-logo"><span style="color:#0d1f3c;font-family:\'DM Sans\',sans-serif;font-weight:600">unwind</span><span style="color:#F97316;font-family:\'DM Sans\',sans-serif;font-weight:800">GTM</span></div><p style="color:#4B5A7A;font-size:0.8rem;margin-top:0.5rem">AI for Business · Agent Development Repo</p></div></footer>');
})();
