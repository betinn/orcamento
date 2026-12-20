// Antes de a página aparecer: quem já tem documentos, ou vem para uma tela do app, não vê piscar o texto de apresentação.
try {
  if (localStorage.getItem('usa') || location.hash.length > 2) document.documentElement.classList.add('usa');
} catch { /* sem armazenamento: só pisca */ }
