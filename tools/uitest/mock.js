(function(){
const GB=1e9; const q=new URLSearchParams(location.search);
const models=[{path:"/home/u/models/Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf",file:"Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf",dir:"/home/u/models/Qwen4-35B-A3B-GGUF",size:36.2*GB,modified:0,kind:"llm",mmproj:"/home/u/models/Qwen4-35B-A3B-GGUF/mmproj-F16.gguf",meta:{arch:"qwen4exp",name:"Qwen4-35B-A3B",block_count:65,context_length:1048576,embedding_length:2048,head_count:16,head_count_kv:2,key_length:256,value_length:256,full_attention_interval:4,expert_count:256,nextn_layers:1,file_type:30,size_label:"35B-A3B",has_chat_template:true,pooling:false}},
{path:"/home/u/models/Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf",file:"Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf",dir:"/home/u/models/Qwen4-35B-A3B-GGUF",size:30.9*GB,modified:0,kind:"llm",mmproj:"/home/u/models/Qwen4-35B-A3B-GGUF/mmproj-F16.gguf",meta:{arch:"qwen4exp",name:"Qwen4-35B-A3B",block_count:65,context_length:1048576,embedding_length:2048,head_count:16,head_count_kv:2,key_length:256,value_length:256,full_attention_interval:4,expert_count:256,nextn_layers:1,file_type:30,size_label:"35B-A3B",has_chat_template:true,pooling:false}}];
let cpu=10; const PROJ="/home/u/projects/todo-app";
const FILES={"src/app.js":"import { render } from './ui.js';\n\nconst todos = [];\n\nexport function addTodo(text) {\n  if (!text) return;\n  todos.push({ text, done: false });\n  render(todos);\n}\n\nexport function toggle(i) {\n  todos[i].done = !todos[i].done;\n  render(todos);\n}\n","src/ui.js":"export function render(list) {\n  const el = document.querySelector('#list');\n  el.innerHTML = list.map((t) => `<li>${t.text}</li>`).join('');\n}\n","package.json":"{\n  \"name\": \"todo-app\"\n}\n","README.md":"# Todo app\n"};
const handlers={
 sys_stats:()=>({gpu:{name:"NVIDIA GeForce RTX 3060",util:55,mem_used:11.4*GB,mem_total:12.88*GB,temp:61,power:96},ram_total:33.5*GB,ram_used:9*GB,ram_available:27*GB,swap_total:4.3*GB,swap_used:0.2*GB,cpu:(cpu=Math.min(95,Math.max(5,cpu+Math.random()*20-10))),cpu_threads:16,cpu_name:"Intel(R) Core(TM) i7-10700F"}),
 scan_models:()=>models, fs_list_commands:null, proc_list:()=>q.get('agent')?[{name:'dev',command:'npm run dev',running:true,exit_code:null,secs:40}]:[], browser_status:()=>({running:!!q.get('agent'),binary:'/usr/bin/chromium'}), sd_info:()=>({dir:'',installed:true}), path_exists:({path})=>!path.includes('ltx25'), read_binary_file:async({path})=>(await fetch(path.includes('vid')||path.includes('wide')?'/sample2.png':'/sample.png')).arrayBuffer(), engine_list:()=>[], engine_info:()=>({dir:"",server:"",installed:true,data_dir:"/tmp"}), home_dir:()=>"/home/u", disk_free:()=>200*GB,
 kde_theme:()=>({found:true,dark:true,window_bg:"#202326",window_alt:"#292c30",view_bg:"#141618",view_alt:"#1d1f22",button_bg:"#292c30",header_bg:"#292c30",fg:"#fcfcfc",fg_inactive:"#a1a9b1",accent:"#e18670",selection:"#a36455",selection_fg:"#ffffff",font:"Noto Sans",font_pt:10,mono:"Noto Sans Mono"}),
 fs_list:({path})=>{const r=path.replace(PROJ,"").replace(/^\//,"");const seen=new Map();for(const f of Object.keys(FILES)){if(r&&!f.startsWith(r+"/"))continue;const rest=r?f.slice(r.length+1):f;const parts=rest.split("/");const name=parts[0];if(!seen.has(name))seen.set(name,{name,path:PROJ+"/"+(r?r+"/":"")+name,dir:parts.length>1,size:100});}return [...seen.values()].sort((a,b)=>(b.dir-a.dir)||a.name.localeCompare(b.name));},
 project_tree:()=>Object.keys(FILES), fs_read:({path})=>FILES[path]??"", fs_exists:({path})=>path in FILES, fs_search:()=>[],
 run_program:({args})=>{const a=args.join(" "); if(a.startsWith("rev-parse"))return{code:0,output:"true",timed_out:false,ms:1}; if(a.startsWith("status"))return{code:0,output:"## main\n M src/app.js\n",timed_out:false,ms:1}; return{code:0,output:"",timed_out:false,ms:1};},
};
let cbid=1;
window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"},currentWebview:{windowLabel:"main",label:"main"}},transformCallback:(cb)=>{const id=cbid++;window["_"+id]=cb;return id;},unregisterCallback(){},convertFileSrc:p=>p,invoke:async(cmd,args)=>handlers[cmd]?handlers[cmd](args||{}):null};
window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
localStorage.setItem("niceai-settings",JSON.stringify({state:{settings:{theme:q.get("theme")||"nice",motion:q.get("motion")!=="off",mode:q.get("mode")||"system",lang:q.get("lang")||"en",accent:q.get("accent")?"#"+q.get("accent"):"system",autoLoad:false,modelConfigs:{},defaultModel:models[1].path},sidebar:q.get("sidebar")!=="off",chatId:null},version:7}));
if(q.get("page")==="code-demo") localStorage.setItem("niceai-code",JSON.stringify({root:PROJ,recent:[PROJ],mode:"agent",thinking:true}));if(q.get("view"))localStorage.setItem("niceai-code-view",q.get("view"));
window.addEventListener("load",()=>setTimeout(()=>{
  const S=window.__niceai.useStore; const st=S.getState();
  S.setState({engines:{chat:{status:"ready",model:models[1].path,port:8686,nCtx:16384,vision:true,gpuLayers:"64/66"}},tps:52.6});
  const page=q.get("page")||"chat";
  if(page==="chat-demo"){
    const req=indexedDB.open("niceai"); req.onsuccess=()=>{const db=req.result; const tx=db.transaction(["chats","messages"],"readwrite"); const now=Date.now();
      tx.objectStore("chats").put({id:"c1",title:"Pomodoro timer",createdAt:now,updatedAt:now,leafId:"m2",thinking:true});
      tx.objectStore("messages").put({id:"m1",chatId:"c1",parentId:null,role:"user",content:"Make me a pomodoro timer as one HTML file.",createdAt:now-5000});
      tx.objectStore("messages").put({id:"m2",chatId:"c1",parentId:"m1",role:"assistant",model:"Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf",reasoning:"A pomodoro timer: 25 min work, 5 min break. Single HTML file with inline CSS/JS...",content:"Here is your **Pomodoro timer**:\n\n```html\n<!doctype html>\n<h1 id=t>25:00</h1>\n```",stats:{tps:52.6,tokens:412,ms:19000,promptTokens:820,thinkMs:6200},createdAt:now});
      tx.oncomplete=()=>S.getState().setChatId("c1");};
  } else if(page==="code-demo"){
    st.setPage("code");
    setTimeout(()=>{const C=window.__niceai.useCode;
      const before=FILES["src/app.js"]; const after=before.replace("  if (!text) return;","  if (!text.trim()) return;").replace("  render(todos);\n}\n\nexport","  render(todos);\n  save(todos);\n}\n\nexport");
      const live=q.get("live");
      if(q.get("agent")){ C.setState({plan:[{text:"Read app.js",done:true},{text:"Add storage.js",done:true},{text:"Check in browser",done:false},{text:"Fix issues",done:false}],taskStats:{inTok:48210,cachedTok:41000,outTok:3120,genMs:61000,steps:14,ms:142000,cost:0.0103,priceLabel:"Qwen3.6-35B-A3B · OpenRouter",lastIn:14200}}); }
      C.setState({items:[
       {kind:"user",id:"u1",text:"Save the todos in localStorage so they survive a reload",context:["src/app.js"],checkpoint:{"src/app.js":"x"}},
       {kind:"assistant",id:"a1",text:"",reasoning:"I should look at app.js first, then decide where to put save/load.",thinkMs:4100},
       {kind:"tool",id:"t1",name:"read_file",args:{},status:"done",summary:"Read src/app.js (16 lines)"},
       {kind:"assistant",id:"a2",text:"I'll add a small `storage.js` module and call `save()` after every change.",reasoning:""},
       ...(q.get("agent")?[
         {kind:"tool",id:"p1",name:"update_plan",args:{},status:"done",summary:"Plan: 2/4 done",output:"✓ Read app.js\n✓ Add storage.js\n○ Check in browser\n○ Fix issues"},{kind:"tool",id:"p2",name:"edit_file",args:{},status:"accepted",summary:"Create src/storage.js",diff:{path:"src/storage.js",before:"",after:"export function save(list) {\n  localStorage.setItem('todos', JSON.stringify(list));\n}\n",isNew:true}},
         {kind:"tool",id:"c1",name:"check_project",args:{},status:"done",command:"npm run -s typecheck  &&  npm run -s lint",ask:"Run",summary:"Checked project: all 2 OK",exitCode:0,output:"### typecheck\n### exit 0\n### lint\n### exit 0"},
         {kind:"tool",id:"s1",name:"start_server",args:{},status:"done",command:"npm run dev",ask:"Start",summary:'Server "dev" running at http://localhost:5173/',output:"VITE v8  ready in 212 ms\n  ➜  Local:   http://localhost:5173/"},
         {kind:"tool",id:"b1",name:"browser_open",args:{},status:"done",summary:"Opened http://localhost:5173/",image:"/sample.png"},
         {kind:"tool",id:"b2",name:"browser_type",args:{},status:"done",summary:'Typed into input#new "" + Enter'},{kind:"tool",id:"b2b",name:"browser_read",args:{},status:"done",summary:"Read page text"},{kind:"tool",id:"b2c",name:"read_file",args:{},status:"done",summary:"Read src/storage.js (24 lines)"},
         {kind:"tool",id:"b3",name:"browser_console",args:{},status:"done",summary:"Console: 1 new messages",output:"[uncaught error] TypeError: save is not defined (at app.js:9)"},
         {kind:"assistant",id:"a9",text:"The page threw `save is not defined` — I forgot the import. Fixing it and checking again.",reasoning:""},
         {kind:"tool",id:"s2",name:"stop_server",args:{},status:"pending",command:"npm run preview",ask:"Start",summary:"Start server"},
       ]:[]),
       ...(q.get("harness")?[
         {kind:"question",id:"q1",question:"Should the todos sync across tabs, or is saving per tab enough?",options:[{label:"Per tab is enough",description:"Simplest: save on change, load on start"},{label:"Sync across tabs",description:"Listen to the storage event and re-render"},{label:"Both, with a setting"}],status:"pending"},
         {kind:"planreview",id:"pr1",plan:"## Goal\nTodos survive a reload.\n\n## Changes\n1. **src/storage.js** (new): `save(list)` and `load()` with try/catch for private mode\n2. **src/app.js**: call `save()` after add/toggle, `load()` on start\n\n## Verify\n- `check_project`\n- open in the browser, add 2 todos, reload, both still there",status:"pending"},
         {kind:"tool",id:"dz",name:"run_command",args:{},status:"pending",command:"rm -rf node_modules dist && npm install",ask:"Run",summary:"rm -rf node_modules dist && npm install",danger:"deletes files recursively"},
         {kind:"user",id:"uq",text:"also make the add button bigger",queued:true},
       ]:[]),
       ...(live?[{kind:"assistant",id:"a3",text:"",streaming:true,reasoning:"The user wants persistence. localStorage is simplest. I need a save() helper that JSON-stringifies the todos array, and a load() on startup.\n\nEdge cases: localStorage can throw in private mode, so wrap it in try/catch. The todos array is a module-level const, so push loaded items into it instead of reassigning.\n\nThen render once after loading. ui.js uses innerHTML with t.text — an XSS risk, not part of this task; I'll mention it.\n\nNow write storage.js with two exports: save(list) and load()..."},
                 {kind:"assistant",id:"a4",text:"",streaming:true,reasoning:"",writing:{name:"create_file",path:"src/storage.js",chars:1840,lines:52}}]
              :[{kind:"tool",id:"t3",name:"edit_file",args:{},status:"pending",summary:"Edit src/app.js",diff:{path:"src/app.js",before,after,isNew:false}}]),
      ], running: !!live});
      setTimeout(()=>[...document.querySelectorAll(".tree-row")].find(b=>b.textContent.includes("src"))?.click(),100);
      setTimeout(()=>[...document.querySelectorAll(".tree-row")].find(b=>b.textContent.includes("app.js"))?.click(),500);
    },400);
  } else if(page==="create-demo"){
    const req=indexedDB.open("niceai"); req.onsuccess=()=>{const db=req.result; const tx=db.transaction(["creations"],"readwrite"); const now=Date.now();
      const P=["a cozy wooden cabin in snowy mountains at night, warm light in the windows, photo","neon city street in the rain, cinematic","a red fox in a snowy forest","portrait of an old sailor, oil painting","mountain lake at sunrise, mist"];
      for(let i=0;i<9;i++) tx.objectStore("creations").put({id:"c"+i,kind:i===2?"video":"image",model:i===2?"wan22":"qwen-image",prompt:P[i%5],negative:"",params:{width:i===2?832:1024,height:i===2?480:1024,steps:8,cfg:1,seed:-1,frames:49,fps:24},paths:[i===2?"/x/vid.webm":"/x/img"+i+".png"].concat(i===0?["/x/img0-2.png"]:[]),seeds:[1234+i],ms:9000+i*1000,fav:i===3,createdAt:now-i*60000});
      tx.oncomplete=()=>st.setPage("create");};
    if(q.get("job")) setTimeout(()=>window.__niceai.useCreate.setState({job:{id:"j",modelId:"qwen-image",kind:"image",phase:"running",stage:"sampling",completed:5,total:8,pass:1,elapsed:5000,preview:null,started:Date.now()-6000,prompt:"a cozy wooden cabin in snowy mountains at night"}}),900);
  } else if(page!=="chat") st.setPage(page);
},600));
})();
