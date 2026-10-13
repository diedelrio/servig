// Aplica el tema elegido ANTES de pintar la página (evita el destello claro en quien usa el modo oscuro).
// Es un archivo aparte, no un script en línea: la política de seguridad de contenido (CSP) no admite scripts en línea.
// Debe mantenerse en línea con src/theme.ts: clave 'theme' en localStorage con 'light' | 'dark'; sin valor = automático (sistema).
(function () {
  try {
    var pref = localStorage.getItem('theme');
    // Dentro de un iframe de otra web el formulario va en claro, salvo que la web lo pida con ?theme=dark o ?theme=auto.
    if (window.self !== window.top) {
      var q = new URLSearchParams(location.search).get('theme');
      pref = q === 'dark' || q === 'auto' ? q : 'light';
    }
    if (pref === 'light' || pref === 'dark') document.documentElement.setAttribute('data-theme', pref);
  } catch (e) { /* sin almacenamiento disponible: queda en automático */ }
})();
