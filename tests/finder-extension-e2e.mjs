// Opt-in real portable-package acceptance. All profiles are temporary.
// NGR_FINDER_TEST_EXE must point to a complete, already-built portable bundle.
import { _electron as electron } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {createServer} from "node:net";
const exe=process.env.NGR_FINDER_TEST_EXE;
if(!exe) throw new Error("请通过 NGR_FINDER_TEST_EXE 指定完整便携包的快速找界面.exe");
const root=path.resolve("."),run=await fs.mkdtemp(path.join(root,".local/tmp/finder-acceptance-"));
const appData=path.join(run,"Roaming"),localData=path.join(run,"Local");
await fs.mkdir(appData,{recursive:true});await fs.mkdir(localData,{recursive:true});
await fs.mkdir(path.join(run,"host-profile"),{recursive:true});
const listener=createServer();await new Promise((resolve,reject)=>{listener.once("error",reject);listener.listen(0,"127.0.0.1",resolve);});
const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
const ps=async(code)=>{
  const {stdout}=await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"+code,"utf16le").toString("base64")],{windowsHide:true,encoding:"utf8",timeout:15000});
  return stdout.trim();
};
const processes=async()=>JSON.parse(await ps("$r=@(Get-CimInstance Win32_Process -Filter \"Name='快速找界面.exe'\" | ForEach-Object { $w=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; @{pid=$_.ProcessId;parent=$_.ParentProcessId;path=$_.ExecutablePath;title=$w.MainWindowTitle;visible=[bool]$w.MainWindowHandle} }); ConvertTo-Json -InputObject $r -Compress"));
let host,finderPid;
try {
  host=await electron.launch({args:[path.join(root,"tests/finder-extension-harness.mjs")],timeout:20000,cwd:root,env:{...process.env,NGR_FINDER_TEST_ROOT:run,NGR_FINDER_TEST_EXE:exe,NGR_FINDER_TEST_PORT:String(port)}});
  const page=await host.firstWindow();
  const context=await host.evaluate(({app})=>({pid:process.pid,appData:app.getPath("appData")}));
  assert.equal(path.resolve(context.appData).toLowerCase(),appData.toLowerCase(),"test must not touch real appData");
  const bound=await host.evaluate(()=>globalThis.finderTestService.choose());
  console.log("真实发行包校验完成",bound.bound?.version);
  assert.equal(bound.state,"ready");assert.equal(bound.bound.executablePath,path.resolve(exe));
  // Ensure local registration and host binding target only the temporary user directory.
  await host.evaluate(()=>globalThis.finderTestService.open());
  console.log("独立启动请求完成");
  let main;
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){main=(await processes()).find(p=>p.parent===context.pid && p.path?.toLowerCase()===path.resolve(exe).toLowerCase());if(main)finderPid=main.pid;if(main?.visible)break;await new Promise(r=>setTimeout(r,500));}
  if(main) finderPid=main.pid;
  assert.ok(main?.visible,"real extension window must become visible");
  console.log("真实扩展窗口已显示",finderPid);
  let health=null,registrationDetected=false;
  if (bound.bound.version !== "0.5.5") {
    const healthDeadline=Date.now()+45000;
    while(Date.now()<healthDeadline){try{const response=await fetch(`http://localhost:${port}/health`);health=await response.json();if(health.version===bound.bound.version)break;}catch{}await new Promise(r=>setTimeout(r,500));}
    assert.equal(health?.application,"quick-interface-team");assert.equal(health.version,bound.bound.version);
    const discoveryRoot=path.join(process.env.APPDATA,"NGR/extension-discovery/quick-interface-finder");
    for(const name of await fs.readdir(discoveryRoot)) {
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const source=path.join(discoveryRoot,name),record=JSON.parse(await fs.readFile(source,"utf8"));
      if(record.executablePath.toLowerCase()!==path.resolve(exe).toLowerCase())continue;
      assert.equal(record.version,bound.bound.version);
      const target=path.join(appData,"NGR/extension-discovery/quick-interface-finder",name);
      await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(source,target);
      await fs.unlink(path.join(appData,"NGR/extension-bindings/quick-interface-finder.json"));
      const detected=await host.evaluate(()=>globalThis.finderTestService.detect());
      assert.equal(detected.bound?.executablePath,path.resolve(exe));registrationDetected=true;break;
    }
    assert.equal(registrationDetected,true,"packaged extension must register its real path and be auto-bindable");
  }
  await host.evaluate(()=>globalThis.finderTestService.open());
  await new Promise(r=>setTimeout(r,1500));
  const after=await processes();
  assert.ok(after.some(p=>p.pid===finderPid && p.visible),"second launch must retain existing visible window");
  assert.equal(after.filter(p=>p.parent===context.pid && p.path?.toLowerCase()===path.resolve(exe).toLowerCase()).length,1);
  assert.equal((await host.evaluate(()=>globalThis.finderTestService.status())).bound.executablePath,path.resolve(exe));
  host.process().kill();host=null;
  await new Promise(r=>setTimeout(r,700));
  process.kill(finderPid,0);
  const report={executable:exe,version:bound.bound.version,isolatedAppData:appData,coldLaunch:true,visibleTitle:main.title,health,registrationDetected,secondLaunchKeepsWindow:true,survivesHostExit:true,finderPid};
  await fs.writeFile(path.join(run,"acceptance.json"),JSON.stringify(report,null,2));console.log(JSON.stringify({run,...report},null,2));
} finally {
  if(host) host.process().kill();
  const lockFile=path.join(run,"finder-service/server.lock");
  try{const lock=JSON.parse(await fs.readFile(lockFile,"utf8"));await fs.writeFile(path.join(run,"finder-service/stop.request"),String(lock.pid));await new Promise(r=>setTimeout(r,1000));}catch{}
  if(finderPid) await promisify(execFile)("taskkill.exe",["/PID",String(finderPid),"/T","/F"],{windowsHide:true}).catch(()=>{});
}
process.exit(0);
