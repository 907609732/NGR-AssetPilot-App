// Real-package test host; never used by the production entrypoint.
import {app,BrowserWindow} from "electron";
import {spawn} from "node:child_process";
import path from "node:path";
import {InterfaceFinderExtension} from "../desktop/services/interface-finder-extension.mjs";
const run=process.env.NGR_FINDER_TEST_ROOT;
if(!run || !path.isAbsolute(run)) throw Error("Missing isolated acceptance directory");
app.setPath("userData",path.join(run,"host-profile"));
app.setPath("appData",path.join(run,"Roaming"));
app.whenReady().then(async () => {
const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
globalThis.finderTestService=new InterfaceFinderExtension({
  appDataPath:app.getPath("appData"),getWindow:()=>win,
  dialog:{showOpenDialog:async()=>({filePaths:[process.env.NGR_FINDER_TEST_EXE]})},
  discover:async()=>[],
  launch:(file,args,options)=>spawn(file,args,{...options,env:{...options.env,QUICK_UI_USER_DATA:path.join(run,"finder-profile"),QUICK_TEAM_DATA:path.join(run,"finder-service"),QUICK_TEAM_PORT:process.env.NGR_FINDER_TEST_PORT,QUICK_TEAM_HOST:"127.0.0.1"}}),
});
await win.loadURL("about:blank");
});
