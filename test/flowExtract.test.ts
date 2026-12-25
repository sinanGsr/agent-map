import { describe, expect, it } from 'vitest';
import { extract, sqlUses } from '../src/flow/extract';
import { bestRoute, matchScore, parseUrl } from '../src/flow/paths';
import { clean } from '../src/flow/text';

const segs = (s: string) => parseUrl(s).segments;

describe('clean', () => {
  it('keeps positions and survives URLs, apostrophes and nested templates', () => {
    const src = "a('http://x.y/z'); // it's a comment\nb(`q ${f(`in`)} w`)\n<p>Don't</p>; c('d')";
    const c = clean(src, 'js');
    expect(c.code).toHaveLength(src.length);
    expect(c.mask).toHaveLength(src.length);
    expect(c.code).not.toContain('comment');
    expect(c.strings.map((s) => s.text)).toEqual(['http://x.y/z', 'q ${f(`in`)} w', 'd']);
  });
});

describe('paths', () => {
  it('brings every parameter style to one form', () => {
    for (const p of ['/boats/:id', '/boats/{id}', '/boats/[id]', '/boats/<int:id>', '/boats/$id', '${API}/boats/${b.id}?x=1', 'http://localhost:3000/boats/${id}']) {
      expect(segs(p), p).toEqual(['boats', '*']);
    }
    expect(segs('/boats${query}')).toEqual(['boats']);
    expect(parseUrl('https://maps.googleapis.com/maps/x').host).toBe('maps.googleapis.com');
  });

  it('allows a hidden base path, but no other difference', () => {
    expect(matchScore(segs('/boats/$id'), segs('/api/v1/boats/:id'))).toBeGreaterThan(0);
    expect(matchScore(segs('/boats/$id'), segs('/boats'))).toBe(0);
    expect(matchScore(segs('/$a/$b'), segs('/:x/:y'))).toBe(0); // nothing static: no evidence
  });

  it('prefers the closest route, respects the method, and refuses to guess on a tie', () => {
    const r = (method: string, p: string) => ({ method, segments: segs(p) });
    const routes = [r('GET', '/admin/boats'), r('GET', '/api/boats'), r('POST', '/api/boats')];
    expect(bestRoute('GET', segs('/boats'), routes)).toBe(routes[1]);
    expect(bestRoute('POST', segs('/boats'), routes)).toBe(routes[2]);
    expect(bestRoute('GET', segs('/list'), [r('GET', '/a/list'), r('GET', '/b/list')])).toBeUndefined();
  });
});

describe('sqlUses', () => {
  it('finds tables with read or write, not CTEs, functions or prose', () => {
    const q = `WITH recent AS (SELECT * FROM bookings) SELECT EXTRACT(year FROM created) FROM recent JOIN "users" u ON true, generate_series(1,2)`;
    expect(sqlUses(q).map((t) => [t.name, t.op])).toEqual([['bookings', 'read'], ['users', 'read']]);
    expect(sqlUses('INSERT INTO trips (id) VALUES ($1)')).toMatchObject([{ name: 'trips', op: 'write' }]);
    expect(sqlUses('UPDATE trips SET a = 1')).toMatchObject([{ name: 'trips', op: 'write' }]);
    expect(sqlUses('Select a boat from the list')).toEqual([]);
  });
});

describe('extract', () => {
  it('reads Express routes and takes the last argument as handler, not the middleware', () => {
    const f = extract(`const router = express.Router();\nrouter.get('/boats/:id', auth, getBoat);\napp.get('port');`, 'js');
    expect(f.routes).toMatchObject([{ method: 'GET', path: '/boats/:id', handler: ['getBoat'], line: 2 }]);
    expect(extract(`const app = require('express')();\napp.post('/x', (req, res) => {});`, 'js').routes).toHaveLength(1);
  });

  it('reads chi, gin, net/http and gorilla routes with their prefixes', () => {
    const f = extract(
      `func r() {\n r.Route("/v1", func(r chi.Router) {\n  r.Get("/a", h.A)\n })\n g := e.Group("/api")\n g.POST("/b", B)\n mux.HandleFunc("DELETE /c", C)\n m.HandleFunc("/d", D).Methods("PUT")\n}`, 'go');
    expect(f.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v1/a', 'POST /api/b', 'DELETE /c', 'PUT /d']);
  });

  // Double slashes are fine here: parseUrl drops them.
  it('reads FastAPI, Nest and Spring routes', () => {
    expect(extract(`router = APIRouter(prefix="/boats")\n@router.get("/{id}")\nasync def one(id):\n    pass`, 'py').routes).toMatchObject([{ method: 'GET', path: '/boats/{id}', handler: ['one'] }]);
    expect(extract(`@Controller('boats')\nexport class B {\n  @Post('new')\n  create(@Body() b: X) {\n  }\n}`, 'js').routes).toMatchObject([{ method: 'POST', path: 'boats/new', handler: ['create'] }]);
    expect(extract(`@RequestMapping("/boats")\nclass B {\n  @GetMapping("/all")\n  public List<X> all() {\n  }\n}`, 'jvm').routes).toMatchObject([{ method: 'GET', path: '/boats//all' }]);
  });

  it('finds HTTP calls in many shapes, and nothing that only looks like one', () => {
    const js = extract(
      `api.post<Res<X>>('/a', b);\nfetch(\`\${API}/b/\${id}\`, { method: 'DELETE' });\napiGet<T>('/c');\nfetch(base + '/d');\ndownload('/api/e');\naxios({ url: '/f', method: 'put' });\nparams.get('/no');\nmap.get('x');\n// api.get('/comment')`, 'js');
    expect(js.calls.map((c) => `${c.method} ${c.url.text}`).sort()).toEqual(['ANY /api/e', 'DELETE ${API}/b/${id}', 'GET /c', 'GET /d', 'POST /a', 'PUT /f']);
    const dart = extract(`Future<void> a() async {\n  await http.get(Uri.parse('$baseUrl/x/$id'));\n  await dio.post(Endpoints.login);\n}`, 'dart');
    expect(dart.calls.map((c) => [c.method, c.url.text ?? c.url.constant])).toEqual([['GET', '$baseUrl/x/$id'], ['POST', 'Endpoints.login']]);
  });

  it('knows collections, and whether they are read or written', () => {
    const f = extract(
      `import firestore from 'firebase/firestore';\nconst a = () => getDocs(collection(db, 'boats'));\nconst b = () => addDoc(collection(db, 'trips'), x);\nconst c = () => db.collection('users').doc(id).update(x);`, 'js');
    expect(f.stores.map((s) => [s.name.text, s.op])).toEqual([['boats', 'read'], ['trips', 'write'], ['users', 'write']]);
    const rtdb = extract(`const boatsRef = db.ref("boats");\nfunction add() { return boatsRef.push(1); }\nconst v = ref('');`, 'js');
    expect(rtdb.stores.map((s) => [s.name.text, s.op])).toEqual([['boats', 'write']]);
  });

  it('makes members of an object the units, and ignores functions inside functions', () => {
    const f = extract(`export const api = {\n  login: () => post('/login'),\n  logout: () => post('/logout'),\n};\nexport function useX() {\n  const inner = () => 1;\n  return useMutation({\n    mutationFn: () => api.login(),\n  });\n}`, 'js');
    expect(f.units.map((u) => u.name)).toEqual(['login', 'logout', 'useX']);
  });
});
