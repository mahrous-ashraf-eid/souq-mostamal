import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
const p=await b.newPage();await p.setViewport({width:390,height:844});const errs=[];p.on('pageerror',e=>errs.push(String(e)));
await p.goto('http://localhost:3700/#/browse',{waitUntil:'networkidle0'});
await p.setOfflineMode(true);await p.evaluate(()=>window.dispatchEvent(new Event('offline')));await new Promise(r=>setTimeout(r,300));
const shown=!!(await p.$('.offline-bar'));console.log('bar shown:',shown);await p.screenshot({path:'/tmp/qa/souq/offline-390.png'});
await p.setOfflineMode(false);await p.evaluate(()=>window.dispatchEvent(new Event('online')));await new Promise(r=>setTimeout(r,300));
const gone=!(await p.$('.offline-bar'));console.log('bar gone:',gone,'errors:',errs.length);await b.close();process.exit(shown&&gone&&!errs.length?0:1);
