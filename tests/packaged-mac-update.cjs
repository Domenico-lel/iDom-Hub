// Drive a real packaged launcher through its renderer button and production IPC.
// Only fixture bundles are re-signed/instrumented; no installed app or user data is changed.
const fs=require('node:fs/promises');
const path=require('node:path');const os=require('node:os');const crypto=require('node:crypto');
const {createReadStream}=require('node:fs');const {spawn,execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);const assert=require('node:assert/strict');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const asar=require(require.resolve('@electron/asar',{paths:[require.resolve('electron-builder')]}));
if(process.platform!=='darwin'){console.log('SKIP packaged Mac update on other platforms');process.exit(0);}
(async()=>{
 const rollback=process.argv.includes('--rollback');
 const bridge=process.argv.includes('--bridge');
 const source=path.resolve(process.argv.slice(2).find(arg=>!arg.startsWith('-'))||'dist/mac-universal/iDom Launcher.app');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"idom packaged user's update-"));
 const target=path.join(root,'installed','iDom Launcher.app'),newApp=path.join(root,'image','iDom Launcher.app');
 const data=path.join(root,'data'),report=path.join(root,'report.jsonl'),image=path.join(root,bridge?'update.dmg':'update.zip'),releaseFile=path.join(root,'release.json');
 const buildVersion=require('../package.json').version;
 const current=bridge?'1.0.8':buildVersion;
 const parts=buildVersion.split('.').map(Number);parts[2]++;
 const next=bridge?buildVersion:parts.join('.');
 const assetName=bridge?'iDom-Launcher-macOS.dmg':'iDom-Launcher-macOS-update.zip';
 let parent,pids=[];
 try{
  await fs.mkdir(data,{recursive:true});
  const bootstrap=`const {app}=require('electron');const fs=require('node:fs');const path=require('node:path');const {Readable}=require('node:stream');
const data=${JSON.stringify(data)},report=${JSON.stringify(report)},releaseFile=${JSON.stringify(releaseFile)},image=${JSON.stringify(image)};
function log(event,extra={}){fs.appendFileSync(report,JSON.stringify({event,pid:process.pid,version:require('./package.json').version,...extra})+'\\n');}
const setPath=app.setPath.bind(app);app.setPath=(key,value)=>setPath(key,key==='userData'?data:value);app.setPath('userData',data);
global.fetch=async url=>{const release=JSON.parse(fs.readFileSync(releaseFile,'utf8'));if(String(url).endsWith('/iDom-Hub/releases/latest'))return new Response(JSON.stringify(release));if(String(url)===release.assets[0].browser_download_url)return new Response(Readable.toWeb(fs.createReadStream(image)));return new Response('{}',{status:404});};
log('boot');
if(${rollback} && require('./package.json').version===${JSON.stringify(next)}){
  require('./src/self-updater.cjs').SelfUpdater.prototype.confirmLaunch=async()=>false;
}
app.on('browser-window-created',(_event,win)=>{win.webContents.on('did-finish-load',()=>{log('renderer-ready');if(require('./package.json').version===${JSON.stringify(current)}&&!fs.readFileSync(report,'utf8').includes('button-clicked')){const timer=setInterval(async()=>{if(win.isDestroyed())return clearInterval(timer);try{const clicked=await win.webContents.executeJavaScript('(function(){const b=document.querySelector("#launcher-update-button");if(!b||b.disabled||document.querySelector("#launcher-update-banner").hidden)return false;b.click();return true;})()');if(clicked){clearInterval(timer);log('button-clicked');}}catch(e){log('error',{message:e.message});}},100);}});});
if(${rollback}){
  const Updater=require('./src/self-updater.cjs').SelfUpdater;
  const prepare=Updater.prototype.prepare;
  Updater.prototype.prepare=function(){this.ackTimeout=8;return prepare.call(this);};
}
require('./src/main.cjs');`;
  for(const [bundle,version] of [[target,current],[newApp,next]]){
   await fs.mkdir(path.dirname(bundle),{recursive:true});await run('/usr/bin/ditto',[source,bundle]);
   const archive=path.join(bundle,'Contents/Resources/app.asar');const unpack=path.join(root,'unpack-'+version);asar.extractAll(archive,unpack);
   const pkg=JSON.parse(await fs.readFile(path.join(unpack,'package.json'),'utf8'));pkg.version=version;pkg.main='test-bootstrap.cjs';
   if(bridge&&version===current){
    for(const [tracked,destination] of [
     ['src/self-updater.cjs',path.join(unpack,'src/self-updater.cjs')],
     ['src/update-helpers/mac.sh',path.join(bundle,'Contents/Resources/update-helpers/mac.sh')]
    ]){
     const {stdout}=await run('git',['show',`v${current}:${tracked}`]);
     await fs.writeFile(destination,stdout);
    }
   }
   await fs.writeFile(path.join(unpack,'package.json'),JSON.stringify(pkg));await fs.writeFile(path.join(unpack,'test-bootstrap.cjs'),bootstrap);
   await fs.rm(archive);await asar.createPackage(unpack,archive);await fs.rm(unpack,{recursive:true,force:true});
   const plist=path.join(bundle,'Contents/Info.plist');await run('/usr/bin/plutil',['-replace','CFBundleShortVersionString','-string',version,plist]);
   await run('/usr/bin/plutil',['-remove','ElectronAsarIntegrity',plist]).catch(()=>{});
   await run('/usr/bin/codesign',['--force','--deep','--sign','-',bundle]);await run('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
  }
  if(bridge){
   for(let attempt=0;attempt<3;attempt++){
    try{
     await fs.rm(image,{force:true});
     await run('/usr/bin/hdiutil',['create','-ov','-volname','iDom Update Test','-fs','HFS+','-srcfolder',path.dirname(newApp),'-format','UDRO',image],{timeout:180000});
     break;
    }catch(error){
     console.error('Fixture image creation:',error.stderr||error.message);
     if(attempt===2)throw error;
     await delay(3000);
    }
   }
  }else{
   await run('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',newApp,image],{timeout:120000});
  }
  await fs.writeFile(path.join(data,'existing-settings.json'),'saved user data');
  const hash=crypto.createHash('sha256');for await(const chunk of createReadStream(image))hash.update(chunk);
  await fs.writeFile(releaseFile,JSON.stringify({tag_name:'v'+next,assets:[{name:assetName,size:(await fs.stat(image)).size,digest:'sha256:'+hash.digest('hex'),browser_download_url:`https://github.com/Domenico-lel/iDom-Hub/releases/download/v${next}/${assetName}`}]}));
  parent=spawn(path.join(target,'Contents/MacOS/iDom Launcher'),[],{stdio:'ignore'});pids.push(parent.pid);
  const deadline=Date.now()+180000;let outcome;
  while(Date.now()<deadline){
   try{outcome=JSON.parse(await fs.readFile(path.join(data,'self-updates/last-result.json'),'utf8'));break;}catch{}
   await delay(250);
  }
  let events=[];
  for(let i=0;i<80;i++){
   events=(await fs.readFile(report,'utf8')).trim().split('\n').map(l=>JSON.parse(l));
   const ready=events.filter(e=>e.event==='renderer-ready'&&e.version===(rollback?current:next));
   if(ready.length>=(rollback?2:1))break;
   await delay(250);
  }
  pids.push(...events.map(e=>e.pid));
  console.log(JSON.stringify(events));
  if(!outcome||outcome.success===rollback){for(const job of await fs.readdir(path.join(data,'self-updates')).catch(()=>[])){if(job.startsWith('job-'))console.error(await fs.readFile(path.join(data,'self-updates',job,'helper.log'),'utf8').catch(()=>''));}}
  assert.ok(events.some(e=>e.event==='button-clicked'&&e.version===current),'Production update button was clicked');
  assert.equal(outcome?.success,!rollback);assert.equal(outcome.version,next);
  if(rollback)assert.equal(events.filter(e=>e.event==='renderer-ready'&&e.version===current).length,2,'Previous renderer must start again');
  assert.equal(await fs.readFile(path.join(data,'existing-settings.json'),'utf8'),'saved user data');
  assert.ok(events.some(e=>e.event==='renderer-ready'&&e.version===next),'New packaged renderer must load');
  assert.notEqual(parent.exitCode,null,'Old packaged app must exit');
  asar.uncache(path.join(target,'Contents/Resources/app.asar'));
  const installed=JSON.parse(asar.extractFile(path.join(target,'Contents/Resources/app.asar'),'package.json').toString());assert.equal(installed.version,rollback?current:next);
  const job=path.join(data,'self-updates','job-'+outcome.token);if(rollback)await assert.rejects(fs.access(path.join(job,'ack.json')));
  else assert.equal(JSON.parse(await fs.readFile(path.join(job,'ack.json'),'utf8')).version,next);
  for(let i=0;i<100;i++){if(!(await fs.readdir(path.dirname(target))).some(n=>n.includes('-backup-')||n.includes('-update-')))break;await delay(100);}
  const remaining=await fs.readdir(path.dirname(target));assert.ok(!remaining.some(n=>n.includes('-backup-')||n.includes('-update-')),'Staged bundle and backup are cleaned');
  console.log(`PASS packaged macOS ${current} -> ${next}: real renderer button, production IPC, verified ${bridge?'DMG':'ZIP'}, physical helper, parent exit, replacement and ${rollback?'rollback':'startup acknowledgement'}.`);
 }finally{
  try{const events=(await fs.readFile(report,'utf8')).trim().split('\n').map(l=>JSON.parse(l));pids.push(...events.map(e=>e.pid));}catch{}
  for(const pid of new Set(pids)){try{const {stdout}=await run('/bin/ps',['-p',String(pid),'-o','comm=']);if(stdout.includes(target+'/Contents/MacOS/'))process.kill(pid,'SIGTERM');}catch{}}
  await delay(1000);await fs.rm(root,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
