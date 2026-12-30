/* Nexuzy Luxe: reveals, hero parallax, icons, gallery lightbox. Never touches forms or payments. */
(()=>{
const d=document,calm=matchMedia('(prefers-reduced-motion: reduce)').matches;
const base=(d.currentScript?.src||'').replace(/js\/theme-luxe\.js.*$/,'');
const sprite=window.LX_SPRITE??base+'icons/sprite.svg';
const NS='http://www.w3.org/2000/svg';
const icon=n=>{const s=d.createElementNS(NS,'svg');s.setAttribute('class','lx-i');s.setAttribute('aria-hidden','true');const u=d.createElementNS(NS,'use');u.setAttribute('href',sprite+'#'+n);s.append(u);return s};
const put=(sel,n)=>d.querySelectorAll(sel).forEach(e=>e.prepend(icon(n),d.createTextNode(' ')));
put('label[for="sf-checkin"]','calendar-check');put('label[for="sf-checkout"]','calendar-x');
put('label[for="sf-adults"]','users');put('label[for="sf-children"]','baby');
put('label[for="sf-rooms"]','bed-double');put('label[for="sf-ac"]','snowflake');
const h=d.querySelector('.hero__content')?.parentElement;
if(h){
 const w='M0 45C150 90 350 0 600 45S1050 0 1200 45C1350 90 1550 0 1800 45S2250 0 2400 45V90H0Z';
 const wave=d.createElementNS(NS,'svg');wave.setAttribute('class','lx-wave');wave.setAttribute('viewBox','0 0 1200 90');wave.setAttribute('preserveAspectRatio','none');wave.setAttribute('aria-hidden','true');
 const wavePath=d.createElementNS(NS,'path');wavePath.setAttribute('style','fill:var(--bg)');wavePath.setAttribute('d',w);wave.append(wavePath);h.after(wave);
 if(!calm)for(let i=0,n=innerWidth<640?8:16;i<n;i++){
  const l=d.createElement('span'),fall=10+Math.random()*10,sway=3+Math.random()*3;
  l.className='lx-leaf';l.textContent=['🍃','🌿','🍂'][i%3];l.setAttribute('aria-hidden','true');
  l.style.left=Math.random()*100+'%';l.style.fontSize=1+Math.random()*1.1+'rem';
  l.style.animationDuration=`${fall}s,${sway}s`;l.style.animationDelay=`${-Math.random()*fall}s,${-Math.random()*sway}s`;
  h.append(l);
 }
}
const q=[...d.querySelectorAll('.testimonial')],box=d.querySelector('.testimonial-grid');
if(box&&q.length>1){
 const dots=d.createElement('div');dots.className='lx-dots';let n=0;
 const show=i=>{n=i;q.forEach((e,j)=>e.hidden=j!==i);[...dots.children].forEach((e,j)=>e.toggleAttribute('aria-current',j===i))};
 q.forEach((_,i)=>{const b=d.createElement('button');b.type='button';b.ariaLabel='Review '+(i+1);b.onclick=()=>show(i);dots.append(b)});
 box.after(dots);show(0);if(!calm)setInterval(()=>{if(!box.matches(':hover'))show((n+1)%q.length)},5000);
}
const up=d.createElement('button');up.className='lx-top';up.type='button';up.ariaLabel='Back to top';up.append(icon('arrow-up'));up.hidden=true;
up.onclick=()=>scrollTo({top:0,behavior:calm?'auto':'smooth'});d.body.append(up);
addEventListener('scroll',()=>up.hidden=scrollY<500,{passive:true});
if(!calm&&'IntersectionObserver'in window){
 const o=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('lx-in');o.unobserve(e.target)}}),{rootMargin:'0px 0px -8% 0px'});
 d.querySelectorAll('.section-head,.split>*,.room-card,.gallery-grid>*,.gallery-mosaic__item,.amenity,.offer-card').forEach(e=>{e.classList.add('lx-r');o.observe(e)});
}
d.addEventListener('click',e=>{
 const i=e.target.closest('.gallery-grid img,.gallery-mosaic img');if(!i||i.closest('.gallery-grid a')||!window.HTMLDialogElement)return;
 e.preventDefault();const box=d.createElement('dialog');box.className='lx-box';
 const big=new Image();big.src=i.currentSrc||i.src;big.alt=i.alt;box.append(big);
 box.onclick=()=>box.close();box.onclose=()=>box.remove();d.body.append(box);box.showModal();
});
})();
/* Nexuzy Grand motion. Libraries load late; the site and booking form work without them. */
(()=>{
const d=document,NS='http://www.w3.org/2000/svg',sprite=window.LX_SPRITE??(d.currentScript?.src||'').replace(/js\/theme-luxe\.js.*$/,'')+'icons/sprite.svg';
const icon=n=>{const s=d.createElementNS(NS,'svg');s.setAttribute('class','lx-i');s.setAttribute('aria-hidden','true');const u=d.createElementNS(NS,'use');u.setAttribute('href',sprite+'#'+n);s.append(u);return s};
for(const [s,n] of [['.theme-toggle__sun','sun'],['.theme-toggle__moon','moon']])d.querySelectorAll(s).forEach(e=>e.replaceChildren(icon(n)));
const chat=d.querySelector('[data-support-toggle]');if(chat)chat.replaceChildren(icon('message-circle'),d.createTextNode(' Support'));
const map=[[/pool|swim/i,'waves-horizontal'],[/wi-?fi|internet/i,'wifi'],[/park/i,'car'],[/restaurant|dining|food/i,'utensils'],[/spa|massage/i,'flower-2'],[/gym|fitness/i,'dumbbell'],[/conference|event|hall/i,'presentation'],[/bed/i,'bed-double'],[/guest|occupan/i,'users'],[/bath|shower/i,'bath'],[/tv|television/i,'tv'],[/air|a\/?c\b|cool/i,'snowflake']];
d.querySelectorAll('.amenity').forEach(a=>{const i=a.querySelector('.amenity__icon');if(i)i.replaceChildren(icon((map.find(m=>m[0].test(a.textContent))||[0,'sparkles'])[1]))});
if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
const fine=matchMedia('(pointer: fine) and (min-width: 901px)').matches;
const load=u=>new Promise((ok,no)=>{const s=d.createElement('script');s.src='https://cdn.jsdelivr.net/npm/'+u;s.onload=ok;s.onerror=no;d.head.append(s)});
load('gsap@3.12.5/dist/gsap.min.js').then(()=>load('gsap@3.12.5/dist/ScrollTrigger.min.js')).then(()=>{
 gsap.registerPlugin(ScrollTrigger);d.documentElement.classList.add('lx-gsap');
 if(d.querySelector('.hero__content')?.parentElement)gsap.timeline({defaults:{ease:'power3.out',duration:1.1}})
  .from('.hero .eyebrow',{y:20,opacity:0})
  .from('.hero h1',{yPercent:40,opacity:0,clipPath:'inset(0 0 100% 0)'},'-=.8')
  .from('.hero__lead,.hero__actions',{y:24,opacity:0,stagger:.12},'-=.7');
 d.querySelectorAll('.intro-media img,.dining-media img,.gallery-mosaic img').forEach(i=>gsap.fromTo(i,{yPercent:-4,scale:1.1},{yPercent:4,scale:1.1,ease:'none',scrollTrigger:{trigger:i,scrub:true}}));
 d.querySelectorAll('.stat strong').forEach(e=>{const t=e.textContent.trim();if(!/^\d+$/.test(t))return;const o={v:0};gsap.to(o,{v:+t,duration:1.6,snap:{v:1},onUpdate:()=>e.textContent=o.v,scrollTrigger:{trigger:e,once:true}})});
 if(fine)load('lenis@1.1.13/dist/lenis.min.js').then(()=>{const l=new Lenis({prevent:n=>n.closest('[data-support-panel],dialog')});l.on('scroll',ScrollTrigger.update);gsap.ticker.add(t=>l.raf(t*1000))});
}).catch(()=>{});
if(!fine)return;
d.querySelectorAll('.room-card,.hero .btn').forEach(e=>{const btn=e.matches('.btn');
 e.addEventListener('pointermove',v=>{const r=e.getBoundingClientRect(),x=(v.clientX-r.left)/r.width-.5,y=(v.clientY-r.top)/r.height-.5;e.style.transform=btn?`translate(${x*10}px,${y*8}px)`:`perspective(900px) rotateX(${-y*4}deg) rotateY(${x*4}deg)`});
 e.addEventListener('pointerleave',()=>e.style.transform='')});
const hero=d.querySelector('.hero__content')?.parentElement;
if(hero)load('three@0.160.0/build/three.min.js').then(()=>{
 const r=new THREE.WebGLRenderer({alpha:true});r.domElement.className='lx-3d';hero.append(r.domElement);
 const sc=new THREE.Scene(),cam=new THREE.PerspectiveCamera(60,1,.1,50);cam.position.z=8;
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(Array.from({length:1200},()=>(Math.random()-.5)*16),3));
 const p=new THREE.Points(g,new THREE.PointsMaterial({color:0xe2c681,size:.035,transparent:true,opacity:.7}));sc.add(p);
 const size=()=>{r.setSize(hero.clientWidth,hero.clientHeight,false);cam.aspect=hero.clientWidth/hero.clientHeight;cam.updateProjectionMatrix()};size();addEventListener('resize',size);
 let mx=0,on=true;hero.addEventListener('pointermove',e=>mx=e.clientX/innerWidth-.5);
 new IntersectionObserver(e=>on=e[0].isIntersecting).observe(hero);
 r.setAnimationLoop(t=>{if(!on)return;p.rotation.y=t*.00002;cam.position.x+=(mx-cam.position.x)*.03;r.render(sc,cam)});
}).catch(()=>{});
})();
/* Contact and social icons, taken from the hotel's own links */
(()=>{
const d=document,B={"facebook": "<path d=\"M16 8.049c0-4.446-3.582-8.05-8-8.05C3.58 0-.002 3.603-.002 8.05c0 4.017 2.926 7.347 6.75 7.951v-5.625h-2.03V8.05H6.75V6.275c0-2.017 1.195-3.131 3.022-3.131.876 0 1.791.157 1.791.157v1.98h-1.009c-.993 0-1.303.621-1.303 1.258v1.51h2.218l-.354 2.326H9.25V16c3.824-.604 6.75-3.934 6.75-7.951\"/>", "instagram": "<path d=\"M8 0C5.829 0 5.556.01 4.703.048 3.85.088 3.269.222 2.76.42a3.9 3.9 0 0 0-1.417.923A3.9 3.9 0 0 0 .42 2.76C.222 3.268.087 3.85.048 4.7.01 5.555 0 5.827 0 8.001c0 2.172.01 2.444.048 3.297.04.852.174 1.433.372 1.942.205.526.478.972.923 1.417.444.445.89.719 1.416.923.51.198 1.09.333 1.942.372C5.555 15.99 5.827 16 8 16s2.444-.01 3.298-.048c.851-.04 1.434-.174 1.943-.372a3.9 3.9 0 0 0 1.416-.923c.445-.445.718-.891.923-1.417.197-.509.332-1.09.372-1.942C15.99 10.445 16 10.173 16 8s-.01-2.445-.048-3.299c-.04-.851-.175-1.433-.372-1.941a3.9 3.9 0 0 0-.923-1.417A3.9 3.9 0 0 0 13.24.42c-.51-.198-1.092-.333-1.943-.372C10.443.01 10.172 0 7.998 0zm-.717 1.442h.718c2.136 0 2.389.007 3.232.046.78.035 1.204.166 1.486.275.373.145.64.319.92.599s.453.546.598.92c.11.281.24.705.275 1.485.039.843.047 1.096.047 3.231s-.008 2.389-.047 3.232c-.035.78-.166 1.203-.275 1.485a2.5 2.5 0 0 1-.599.919c-.28.28-.546.453-.92.598-.28.11-.704.24-1.485.276-.843.038-1.096.047-3.232.047s-2.39-.009-3.233-.047c-.78-.036-1.203-.166-1.485-.276a2.5 2.5 0 0 1-.92-.598 2.5 2.5 0 0 1-.6-.92c-.109-.281-.24-.705-.275-1.485-.038-.843-.046-1.096-.046-3.233s.008-2.388.046-3.231c.036-.78.166-1.204.276-1.486.145-.373.319-.64.599-.92s.546-.453.92-.598c.282-.11.705-.24 1.485-.276.738-.034 1.024-.044 2.515-.045zm4.988 1.328a.96.96 0 1 0 0 1.92.96.96 0 0 0 0-1.92m-4.27 1.122a4.109 4.109 0 1 0 0 8.217 4.109 4.109 0 0 0 0-8.217m0 1.441a2.667 2.667 0 1 1 0 5.334 2.667 2.667 0 0 1 0-5.334\"/>", "twitter-x": "<path d=\"M12.6.75h2.454l-5.36 6.142L16 15.25h-4.937l-3.867-5.07-4.425 5.07H.316l5.733-6.57L0 .75h5.063l3.495 4.633L12.601.75Zm-.86 13.028h1.36L4.323 2.145H2.865z\"/>", "whatsapp": "<path d=\"M13.601 2.326A7.85 7.85 0 0 0 7.994 0C3.627 0 .068 3.558.064 7.926c0 1.399.366 2.76 1.057 3.965L0 16l4.204-1.102a7.9 7.9 0 0 0 3.79.965h.004c4.368 0 7.926-3.558 7.93-7.93A7.9 7.9 0 0 0 13.6 2.326zM7.994 14.521a6.6 6.6 0 0 1-3.356-.92l-.24-.144-2.494.654.666-2.433-.156-.251a6.56 6.56 0 0 1-1.007-3.505c0-3.626 2.957-6.584 6.591-6.584a6.56 6.56 0 0 1 4.66 1.931 6.56 6.56 0 0 1 1.928 4.66c-.004 3.639-2.961 6.592-6.592 6.592m3.615-4.934c-.197-.099-1.17-.578-1.353-.646-.182-.065-.315-.099-.445.099-.133.197-.513.646-.627.775-.114.133-.232.148-.43.05-.197-.1-.836-.308-1.592-.985-.59-.525-.985-1.175-1.103-1.372-.114-.198-.011-.304.088-.403.087-.088.197-.232.296-.346.1-.114.133-.198.198-.33.065-.134.034-.248-.015-.347-.05-.099-.445-1.076-.612-1.47-.16-.389-.323-.335-.445-.34-.114-.007-.247-.007-.38-.007a.73.73 0 0 0-.529.247c-.182.198-.691.677-.691 1.654s.71 1.916.81 2.049c.098.133 1.394 2.132 3.383 2.992.47.205.84.326 1.129.418.475.152.904.129 1.246.08.38-.058 1.171-.48 1.338-.943.164-.464.164-.86.114-.943-.049-.084-.182-.133-.38-.232\"/>", "youtube": "<path d=\"M8.051 1.999h.089c.822.003 4.987.033 6.11.335a2.01 2.01 0 0 1 1.415 1.42c.101.38.172.883.22 1.402l.01.104.022.26.008.104c.065.914.073 1.77.074 1.957v.075c-.001.194-.01 1.108-.082 2.06l-.008.105-.009.104c-.05.572-.124 1.14-.235 1.558a2.01 2.01 0 0 1-1.415 1.42c-1.16.312-5.569.334-6.18.335h-.142c-.309 0-1.587-.006-2.927-.052l-.17-.006-.087-.004-.171-.007-.171-.007c-1.11-.049-2.167-.128-2.654-.26a2.01 2.01 0 0 1-1.415-1.419c-.111-.417-.185-.986-.235-1.558L.09 9.82l-.008-.104A31 31 0 0 1 0 7.68v-.123c.002-.215.01-.958.064-1.778l.007-.103.003-.052.008-.104.022-.26.01-.104c.048-.519.119-1.023.22-1.402a2.01 2.01 0 0 1 1.415-1.42c.487-.13 1.544-.21 2.654-.26l.17-.007.172-.006.086-.003.171-.007A100 100 0 0 1 7.858 2zM6.4 5.209v4.818l4.157-2.408z\"/>"};
const P={phone:'<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',pin:'<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',users:'<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M17 5a4 4 0 0 1 0 7M22 21a7 7 0 0 0-4-6"/>',bed:'<path d="M2 20V5M2 9h17a3 3 0 0 1 3 3v8M2 16h20M7 9v7"/>',size:'<path d="M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6"/>'};
const shape=(inner,viewBox,cls)=>{const doc=new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+viewBox+'">'+inner+'</svg>','image/svg+xml');const s=d.importNode(doc.documentElement,true);s.setAttribute('class',cls);s.setAttribute('aria-hidden','true');return s};
const svg=n=>B[n]?shape(B[n],'0 0 16 16','lx-i lx-b'):shape(P[n],'0 0 24 24','lx-i');
const kind=h=>/^tel:/.test(h)?'phone':/^mailto:/.test(h)?'mail':/wa\.me|whatsapp/.test(h)?'whatsapp':/facebook/.test(h)?'facebook':/instagram/.test(h)?'instagram':/twitter\.com|\/\/x\.com/.test(h)?'twitter-x':/youtube/.test(h)?'youtube':/google\.[a-z.]+\/maps/.test(h)?'pin':'';
d.querySelectorAll('.site-footer a,.contact-list a,.support-panel__contact a').forEach(a=>{
 const k=kind(a.getAttribute('href')||'');if(!k)return;
 if(a.closest('.social')){a.setAttribute('aria-label',a.textContent.trim());a.replaceChildren(svg(k))}else a.prepend(svg(k),d.createTextNode(' '));
});
d.querySelectorAll('.site-footer__brand p.muted').forEach(p=>p.prepend(svg('pin'),d.createTextNode(' ')));
d.querySelectorAll('.room-card__meta li').forEach(li=>{const t=li.textContent;const k=/guest/i.test(t)?'users':/bed|king|queen|twin|double/i.test(t)?'bed':/sq|ft|m²/i.test(t)?'size':'';if(k)li.prepend(svg(k),d.createTextNode(' '))});
/* floating quick contact */
const bar=d.createElement('nav');bar.className='lx-quick';bar.setAttribute('aria-label','Quick contact');
const phone=d.querySelector('.site-footer a[href^="tel:"]'),wa=d.querySelector('a[href*="wa.me"]'),mail=d.querySelector('.site-footer a[href^="mailto:"]');
for(const [el,k,l] of [[phone,'phone','Call'],[wa,'whatsapp','WhatsApp'],[mail,'mail','Email']]){
 if(!el)continue;const a=d.createElement('a');a.href=el.href;a.append(svg(k));a.setAttribute('aria-label',l);a.title=l;bar.append(a)}
if(bar.children.length)d.body.append(bar);
})();
/* room page banner uses the room's own cover photo */
(()=>{const c=document.querySelector('.split>div>.hero'),h=document.querySelector('.page-head');if(c&&h&&c.style.backgroundImage)h.style.setProperty('--lx-cover',c.style.backgroundImage)})();
/* Nexuzy Sea: decoration only, never blocks clicks */
(()=>{
const d=document,A={"clown": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 60\"><path d=\"M70 30L98 8Q90 30 98 52Z\" fill=\"#e8561c\" class=\"tl\"/><path d=\"M4 30Q30 2 72 26Q76 30 72 34Q30 58 4 30Z\" fill=\"#ff7a3d\" /><path d=\"M34 13Q50 0 58 16Z\" fill=\"#e8561c\" /><path d=\"M38 46Q52 60 58 43Z\" fill=\"#e8561c\" /><path class=\"\" d=\"M40 17Q48 30 40 43\" fill=\"none\" stroke=\"#fff\" stroke-width=\"5\" stroke-linecap=\"round\"/><path class=\"\" d=\"M56 21Q62 30 56 39\" fill=\"none\" stroke=\"#fff\" stroke-width=\"4\" stroke-linecap=\"round\"/><circle cx=\"19\" cy=\"26\" r=\"4\" fill=\"#fff\"/><circle cx=\"18\" cy=\"26\" r=\"2.2\" fill=\"#062a3f\"/></svg>", "tang": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 60\"><path d=\"M70 30L98 8Q90 30 98 52Z\" fill=\"#ffd23f\" class=\"tl\"/><path d=\"M4 30Q30 2 72 26Q76 30 72 34Q30 58 4 30Z\" fill=\"#2f7de1\" /><path d=\"M34 13Q50 0 58 16Z\" fill=\"#ffd23f\" /><path d=\"M38 46Q52 60 58 43Z\" fill=\"#ffd23f\" /><path class=\"\" d=\"M40 17Q48 30 40 43\" fill=\"none\" stroke=\"#fff\" stroke-width=\"5\" stroke-linecap=\"round\"/><path class=\"\" d=\"M56 21Q62 30 56 39\" fill=\"none\" stroke=\"#fff\" stroke-width=\"4\" stroke-linecap=\"round\"/><circle cx=\"19\" cy=\"26\" r=\"4\" fill=\"#fff\"/><circle cx=\"18\" cy=\"26\" r=\"2.2\" fill=\"#062a3f\"/></svg>", "angel": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 60\"><path d=\"M70 30L98 8Q90 30 98 52Z\" fill=\"#2bb8b0\" class=\"tl\"/><path d=\"M4 30Q30 2 72 26Q76 30 72 34Q30 58 4 30Z\" fill=\"#ffd23f\" /><path d=\"M34 13Q50 0 58 16Z\" fill=\"#2bb8b0\" /><path d=\"M38 46Q52 60 58 43Z\" fill=\"#2bb8b0\" /><path class=\"\" d=\"M40 17Q48 30 40 43\" fill=\"none\" stroke=\"#fff\" stroke-width=\"5\" stroke-linecap=\"round\"/><path class=\"\" d=\"M56 21Q62 30 56 39\" fill=\"none\" stroke=\"#fff\" stroke-width=\"4\" stroke-linecap=\"round\"/><circle cx=\"19\" cy=\"26\" r=\"4\" fill=\"#fff\"/><circle cx=\"18\" cy=\"26\" r=\"2.2\" fill=\"#062a3f\"/></svg>", "turtle": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 130 90\"><path d=\"M45 30Q20 0 8 10Q22 30 40 45Z\" fill=\"#5fae6e\" class=\"fl\"/><path d=\"M45 60Q20 90 8 80Q22 62 40 50Z\" fill=\"#5fae6e\" class=\"fl\"/><path d=\"M95 35L118 20L106 45ZM95 58L118 74L104 50Z\" fill=\"#4d965c\" /><ellipse cx=\"68\" cy=\"46\" rx=\"38\" ry=\"28\" fill=\"#2f6b45\"/><path class=\"\" d=\"M50 30L68 24L88 32L92 52L74 66L52 60L46 44ZM68 24V44M46 44H68L74 66M68 44L92 52\" fill=\"none\" stroke=\"#8fcf8a\" stroke-width=\"2\" stroke-linecap=\"round\"/><circle cx=\"23\" cy=\"46\" r=\"13\" fill=\"#5fae6e\"/><circle cx=\"19\" cy=\"42\" r=\"4\" fill=\"#fff\"/><circle cx=\"18\" cy=\"42\" r=\"2.2\" fill=\"#062a3f\"/></svg>", "jelly": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 70 110\"><path class=\"tn\" d=\"M18 40Q9 58 18 74T18 105\" fill=\"none\" stroke=\"#f7a8d8\" stroke-width=\"3\" stroke-linecap=\"round\"/><path class=\"tn\" d=\"M30 40Q21 58 30 74T30 105\" fill=\"none\" stroke=\"#f7a8d8\" stroke-width=\"3\" stroke-linecap=\"round\"/><path class=\"tn\" d=\"M42 40Q33 58 42 74T42 105\" fill=\"none\" stroke=\"#f7a8d8\" stroke-width=\"3\" stroke-linecap=\"round\"/><path class=\"tn\" d=\"M54 40Q45 58 54 74T54 105\" fill=\"none\" stroke=\"#f7a8d8\" stroke-width=\"3\" stroke-linecap=\"round\"/><path d=\"M5 42Q5 4 35 4T65 42Q50 34 42 42Q35 34 28 42Q20 34 5 42Z\" fill=\"#e879c9\" opacity=\".85\"/><ellipse cx=\"24\" cy=\"20\" rx=\"7\" ry=\"10\" fill=\"#fff\" opacity=\".4\"/></svg>", "whale": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 220 110\"><path d=\"M170 55Q200 40 196 14Q212 30 218 12Q222 48 180 66Z\" fill=\"#3f7fa6\" class=\"tl\"/><path d=\"M8 60Q12 20 80 20Q150 22 182 56Q150 96 80 94Q16 92 8 60Z\" fill=\"#4a90b8\" /><path d=\"M10 66Q60 76 130 70Q100 96 70 92Q22 88 10 66Z\" fill=\"#cfe9f3\" /><path d=\"M90 72Q96 108 130 96Q110 90 112 72Z\" fill=\"#3f7fa6\" class=\"fl\"/><circle cx=\"42\" cy=\"52\" r=\"4\" fill=\"#fff\"/><circle cx=\"41\" cy=\"52\" r=\"2.2\" fill=\"#062a3f\"/><path class=\"tn\" d=\"M52 18Q46 2 32 6M52 18Q60 0 74 6\" fill=\"none\" stroke=\"#cdeffb\" stroke-width=\"4\" stroke-linecap=\"round\"/></svg>", "seahorse": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 60 110\"><path d=\"M34 8Q56 14 46 34Q40 46 50 62Q56 90 34 98Q14 104 18 88Q22 80 32 86Q28 92 36 90Q44 86 36 70Q18 54 28 36L6 28L8 22L26 20Q26 8 34 8Z\" fill=\"#ffb238\" /><path d=\"M47 46Q62 52 50 68Z\" fill=\"#ff7a3d\" class=\"fl\"/><circle cx=\"33\" cy=\"20\" r=\"4\" fill=\"#fff\"/><circle cx=\"32\" cy=\"20\" r=\"2.2\" fill=\"#062a3f\"/></svg>", "crab": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 110 80\"><path class=\"lg\" d=\"M32 52L12 58L8 74\" fill=\"none\" stroke=\"#d94b36\" stroke-width=\"5\" stroke-linecap=\"round\"/><path class=\"lg\" d=\"M36 60L22 70L22 79\" fill=\"none\" stroke=\"#d94b36\" stroke-width=\"5\" stroke-linecap=\"round\"/><path class=\"lg\" d=\"M78 52L98 58L102 74\" fill=\"none\" stroke=\"#d94b36\" stroke-width=\"5\" stroke-linecap=\"round\"/><path class=\"lg\" d=\"M74 60L88 70L88 79\" fill=\"none\" stroke=\"#d94b36\" stroke-width=\"5\" stroke-linecap=\"round\"/><path d=\"M30 36L18 24Q2 26 8 8L16 18L22 4Q36 14 26 24L36 32Z\" fill=\"#ef604a\" class=\"cl\"/><path d=\"M80 36L92 24Q108 26 102 8L94 18L88 4Q74 14 84 24L74 32Z\" fill=\"#ef604a\" class=\"cl\"/><ellipse cx=\"55\" cy=\"50\" rx=\"30\" ry=\"20\" fill=\"#ef604a\"/><path class=\"\" d=\"M46 33V22M64 33V22\" fill=\"none\" stroke=\"#d94b36\" stroke-width=\"3\" stroke-linecap=\"round\"/><circle cx=\"46\" cy=\"20\" r=\"4\" fill=\"#fff\"/><circle cx=\"45\" cy=\"20\" r=\"2.2\" fill=\"#062a3f\"/><circle cx=\"65\" cy=\"20\" r=\"4\" fill=\"#fff\"/><circle cx=\"64\" cy=\"20\" r=\"2.2\" fill=\"#062a3f\"/><path class=\"\" d=\"M46 56Q55 63 64 56\" fill=\"none\" stroke=\"#7c1f12\" stroke-width=\"2.5\" stroke-linecap=\"round\"/></svg>", "octopus": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><path class=\"tn\" d=\"M30 55Q5 70 14 90\" fill=\"none\" stroke=\"#c4568f\" stroke-width=\"8\" stroke-linecap=\"round\"/><path class=\"tn\" d=\"M42 60Q32 80 40 96\" fill=\"none\" stroke=\"#c4568f\" stroke-width=\"8\" stroke-linecap=\"round\"/><path class=\"tn\" d=\"M58 60Q70 80 60 96\" fill=\"none\" stroke=\"#c4568f\" stroke-width=\"8\" stroke-linecap=\"round\"/><path class=\"tn\" d=\"M70 55Q96 70 86 90\" fill=\"none\" stroke=\"#c4568f\" stroke-width=\"8\" stroke-linecap=\"round\"/><path d=\"M18 46Q14 6 50 6T82 46Q76 70 50 68T18 46Z\" fill=\"#d9669f\" /><circle cx=\"38\" cy=\"40\" r=\"4\" fill=\"#fff\"/><circle cx=\"37\" cy=\"40\" r=\"2.2\" fill=\"#062a3f\"/><circle cx=\"62\" cy=\"40\" r=\"4\" fill=\"#fff\"/><circle cx=\"61\" cy=\"40\" r=\"2.2\" fill=\"#062a3f\"/></svg>", "coral": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 90\"><path class=\"\" d=\"M50 90V50M50 62Q24 56 22 24M50 52Q52 28 42 10M50 70Q78 62 76 30M24 40Q10 36 10 22M76 46Q92 42 90 24\" fill=\"none\" stroke=\"#ff7f7f\" stroke-width=\"9\" stroke-linecap=\"round\"/></svg>", "weed": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 40 120\"><path class=\"\" d=\"M14 120Q0 90 16 62T12 6\" fill=\"none\" stroke=\"#2fa37c\" stroke-width=\"8\" stroke-linecap=\"round\"/><path class=\"\" d=\"M28 120Q42 96 28 74T32 34\" fill=\"none\" stroke=\"#57c08f\" stroke-width=\"6\" stroke-linecap=\"round\"/></svg>", "star": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><path d=\"M50 5l11 30 33 3-26 21 9 34-27-19-27 19 9-34L6 38l33-3z\" fill=\"#ff7f5c\" stroke=\"#ff7f5c\" stroke-width=\"9\" stroke-linejoin=\"round\"/><circle cx=\"50\" cy=\"28\" r=\"3.5\" fill=\"#ffd9c4\"/><circle cx=\"50\" cy=\"50\" r=\"3.5\" fill=\"#ffd9c4\"/><circle cx=\"32\" cy=\"45\" r=\"3.5\" fill=\"#ffd9c4\"/><circle cx=\"68\" cy=\"45\" r=\"3.5\" fill=\"#ffd9c4\"/><circle cx=\"39\" cy=\"70\" r=\"3.5\" fill=\"#ffd9c4\"/><circle cx=\"61\" cy=\"70\" r=\"3.5\" fill=\"#ffd9c4\"/></svg>", "shell": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 80 70\"><path d=\"M40 66L6 30Q8 6 40 4T74 30Z\" fill=\"#ffd7c2\" /><path class=\"\" d=\"M40 66L14 22M40 66L28 10M40 66V6M40 66L52 10M40 66L66 22\" fill=\"none\" stroke=\"#e99c82\" stroke-width=\"2.5\" stroke-linecap=\"round\"/><path d=\"M28 60H52L48 69H32Z\" fill=\"#e99c82\" /></svg>", "boat": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 120 100\"><path d=\"M60 6V70H22Z\" fill=\"#fff\" /><path d=\"M65 18V70H98Z\" fill=\"#ff7f5c\" /><path class=\"\" d=\"M62 4V74\" fill=\"none\" stroke=\"#7a5230\" stroke-width=\"3\" stroke-linecap=\"round\"/><path d=\"M10 74H112L94 94H28Z\" fill=\"#0d5f73\" /></svg>"},calm=matchMedia('(prefers-reduced-motion: reduce)').matches,small=innerWidth<640,r=Math.random;
const svgNode=src=>{const doc=new DOMParser().parseFromString(src,'image/svg+xml');return d.importNode(doc.documentElement,true)};
const make=(p,cls,html,css='')=>{const e=d.createElement('span');e.className=cls;if(html)e.append(svgNode(html));e.style.cssText=css;e.setAttribute('aria-hidden','true');p.append(e);return e};
const layer=h=>{const s=d.createElement('div');s.className='lx-sea';s.setAttribute('aria-hidden','true');h.prepend(s);return s};
const swim=(s,n,w,top,t)=>{const e=make(s,'lx-swimmer','',`width:${small?w*.65:w}px;top:${top}%;animation-duration:${t}s;animation-delay:-${r()*t}s`);const i=d.createElement('i');i.append(svgNode(A[n]));e.append(i)};
const bubbles=(s,n)=>{for(let i=0;i<n;i++){const z=5+r()*14;make(s,'lx-bubble','',`left:${r()*100}%;width:${z}px;height:${z}px;animation-duration:${7+r()*9}s;animation-delay:-${r()*12}s`)}};
d.querySelectorAll('.lx-wave').forEach(w=>{const p=w.querySelector('path');w.prepend(p.cloneNode(),p.cloneNode())});
const hero=d.querySelector('.hero__content')?.parentElement;
if(hero){const s=layer(hero);make(s,'lx-boat',A.boat);if(!calm)for(let i=0;i<3;i++)make(s,'lx-gull','<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 16"><path d="M2 12Q11 0 20 10Q29 0 38 12" fill="none" stroke="#fff" stroke-width="2.5"/></svg>',`top:${16+i*7}%;animation-delay:-${i*3+6}s`)}
const water=d.querySelector('.section--testimonials');
if(water){
 const s=layer(water);
 if(!calm){[['whale',190,6,48],['clown',70,22,19],['turtle',110,66,34],['tang',60,76,23],['angel',52,12,27],['clown',44,84,29]].forEach(a=>swim(s,...a));
  [[8,0],[86,6]].forEach(([x,t])=>make(s,'lx-jelly',A.jelly,`left:${x}%;animation-delay:-${t}s`));bubbles(s,small?8:20)}
 [['coral',1,90],['weed',9,44],['octopus',15,70],['weed',30,30],['coral',68,60],['seahorse',80,42],['weed',88,48],['coral',93,80]].forEach(([n,x,w],i)=>make(s,'lx-reef lx-'+n,A[n],`left:${x}%;width:${small?w*.6:w}px;animation-delay:-${i}s`));
}
const foot=d.querySelector('.site-footer');
if(foot){
 const b=d.createElement('div');b.className='lx-beach';b.setAttribute('aria-hidden','true');
 const sand=svgNode('<svg xmlns="http://www.w3.org/2000/svg" class="lx-sand" viewBox="0 0 1200 110" preserveAspectRatio="none"><path d="M0 45Q300 0 600 40T1200 30V110H0Z" fill="#f0dcae"/><path d="M0 80Q350 45 700 80T1200 70V110H0Z" fill="#e3c88f"/></svg>');
 sand.setAttribute('aria-hidden','true');b.append(sand);
 [['star','left:7%;width:48px'],['shell','left:22%;width:40px'],['crab','left:40%;width:66px'],['star','right:14%;width:30px;bottom:44px'],['shell','right:30%;width:28px;bottom:8px']].forEach(([n,c])=>make(b,'lx-'+n,A[n],c));
 const palm=d.createElement('span');palm.textContent='🌴';palm.style.cssText='right:3%;font-size:4rem';palm.setAttribute('aria-hidden','true');b.append(palm);foot.before(b);
}
})();
