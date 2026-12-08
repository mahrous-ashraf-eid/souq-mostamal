// Screenshots of Admin > Analytics and the 404 header at 390/768/1280 (reads only; runs on the throwaway test DB).
import puppeteer from 'puppeteer-core';
const B='http://localhost:3700';
const r=await (await fetch(B+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:'01000000000',pin:'0000'})})).json();
const tok=r.token; const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
const errs=[];const wait=ms=>new Promise(x=>setTimeout(x,ms));
for(const w of [390,768,1280]){const p=await b.newPage();p.on('pageerror',e=>errs.push(w+' '+e));await p.setViewport({width:w,height:900});
 await p.goto(B+'/',{waitUntil:'networkidle0'});await p.evaluate(t=>localStorage.setItem('souq_token',t),tok);
 await p.reload({waitUntil:'networkidle0'});await p.goto(B+'/#/nope',{waitUntil:'networkidle0'});await p.screenshot({path:`/tmp/qa/souq/nf-header-${w}.png`,clip:{x:0,y:0,width:w,height:140}});
 await p.goto(B+'/#/admin',{waitUntil:'networkidle0'});await p.reload({waitUntil:'networkidle0'});await wait(800);
 await p.evaluate(()=>{const bt=[...document.querySelectorAll('button')].find(x=>/تحليل|Analytics/.test(x.textContent));bt&&bt.click()});await wait(1200);
 const ov=await p.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+2);
 console.log(w,'overflow',ov);
 await p.screenshot({path:`/tmp/qa/souq/analytics2-${w}.png`,fullPage:true});await p.close();}
console.log('errors',errs.length,errs.slice(0,3));await b.close();
