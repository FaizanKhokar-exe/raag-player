document.documentElement.classList.add('js');
const b=document.querySelector('header button'),n=document.getElementById('nav');
const set=o=>{n.classList.toggle('open',o);b.setAttribute('aria-expanded',o)};
b.onclick=()=>set(!n.classList.contains('open'));
n.onclick=()=>set(false);
addEventListener('keydown',e=>{if(e.key==='Escape')set(false)});
