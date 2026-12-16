import io, tempfile, time, unittest, zipfile
from pathlib import Path
from types import SimpleNamespace
from server import Store, Content, Admin, UploadError

class UploaderTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.store=Store(Path(self.tmp.name),'http://127.0.0.1:8081')
    def tearDown(self):self.tmp.cleanup()
    def upload(self,name,data,days=7):return self.store.add(name,days,True,io.BytesIO(data),len(data))
    def zip(self,files):
        b=io.BytesIO()
        with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:
            for n,d in files.items():z.writestr(n,d)
        return b.getvalue()
    def request(self,path,headers=None):
        # Exercise the same HTTP routing methods without needing a bound port.
        h=Content.__new__(Content);h.path=path;h.headers={'Host':'127.0.0.1:8081',**(headers or {})};h.server=SimpleNamespace(store=self.store);h.command='GET';result=[]
        h.file=lambda p,extra=None:result.append((200,p.read_bytes()))
        h.output=lambda status,body,content_type=None,headers=None:result.append((status,headers.get('Location') if headers and 'Location' in headers else body))
        h.do_GET();return result[0]
    def test_html_publish_and_delete(self):
        s=self.upload('test.html',b'<h1>hello</h1>',100);p='/s/'+s['id']+'/'
        self.assertEqual(self.request(p),(200,b'<h1>hello</h1>'))
        self.assertEqual(len(self.store.list()),1);self.assertTrue(self.store.delete(s['id']));self.assertEqual(self.request(p)[0],404)
    def test_zip_build_assets_and_spa(self):
        s=self.upload('test.zip',self.zip({'project/package.json':'{}','project/dist/index.html':'<h1>compiled</h1>','project/dist/assets/main.js':'console.log(1)','project/.env':'secret'}));p='/s/'+s['id']+'/'
        self.assertEqual(self.request(p)[1],b'<h1>compiled</h1>');self.assertEqual(self.request(p+'assets/main.js')[1],b'console.log(1)');self.assertEqual(self.request(p+'dashboard',{'Accept':'text/html'})[1],b'<h1>compiled</h1>');self.assertEqual(self.request(p+'.env')[0],404);self.assertEqual(self.request('/assets/main.js',{'Referer':s['url']}),(307,p+'assets/main.js'))
    def test_expiry(self):
        s=self.upload('test.html',b'<h1>hello</h1>')
        with self.store.connect() as db:db.execute('UPDATE sites SET expires=? WHERE id=?',(time.time()-1,s['id']))
        self.assertEqual(self.request('/s/'+s['id']+'/')[0],404);self.store.purge();self.assertFalse((self.store.sites/s['id']).exists())
    def test_bad_zip_and_duration(self):
        for content in [self.zip({'../escape.html':'x'}),self.zip({'package.json':'{}','index.html':'<a>'}),b'not a zip']:
            with self.assertRaises(UploadError):self.upload('bad.zip',content,1)
        with self.assertRaises(UploadError):self.upload('bad.html',b'x',101)
    def test_admin_only(self):
        h=Admin.__new__(Admin);h.headers={'Host':'127.0.0.1:8080'};self.assertFalse(h.can_write());h.headers['X-Uploader-Request']='1';self.assertTrue(h.can_write());h.headers['Sec-Fetch-Site']='cross-site';self.assertFalse(h.can_write())

if __name__=='__main__':unittest.main()
