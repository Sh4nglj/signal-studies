import functools, http.server, os, webbrowser

here = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    # Windows sometimes calls .js plain text, and then the hand tracking does not start
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.wasm': 'application/wasm', '.woff2': 'font/woff2'}

    def log_message(self, *a):
        pass


print('http://localhost:8000   (Ctrl+C stops it)')
webbrowser.open('http://localhost:8000')
http.server.ThreadingHTTPServer(('127.0.0.1', 8000), functools.partial(Handler, directory=here)).serve_forever()
