import http from 'http';
const docs = Array.from({length:20},(_,i)=>({id:i+1,fileKind:i%2?'pdf':'docx',hasPdf:i%2===1,fileExt:i%2?'.pdf':'.docx'}));
http.createServer((req,res)=>{
  const t=20+Math.floor(Math.random()*40); // giả lập latency 20-60ms
  setTimeout(()=>{
    if(req.url.startsWith('/api/documents?')||req.url==='/api/documents'){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({source:'cache',documents:docs}));}
    if(req.url.startsWith('/api/documents/')){res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:true,document:{id:1}}));}
    if(req.url==='/api/dashboard'){res.writeHead(200,{'Content-Type':'application/json'});return res.end('{"ok":true}');}
    res.writeHead(200);res.end('ok');
  },t);
}).listen(8899,()=>console.log('mock on 8899'));
