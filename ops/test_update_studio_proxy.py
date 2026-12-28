import unittest
from update_studio_proxy import parse_port, transform


class UpdateStudioProxyTest(unittest.TestCase):
    def test_updates_loopback_port_and_is_idempotent(self):
        source = (
            'server {\n'
            '    server_name studio.flowsee.ir;\n'
            '    root /var/www/flowsee-studio/dist;\n'
            '    location = /api { return 404; }\n'
            '    location ^~ /api/ {\n'
            '        proxy_pass http://127.0.0.1:3000;\n'
            '    }\n'
            '    location / { try_files $uri $uri/ /index.html; }\n'
            '}\n'
        )
        result = transform(source, 3010)
        self.assertIn('proxy_pass http://127.0.0.1:3010;', result)
        self.assertNotIn(':3000;', result)
        self.assertIn('location = /api { return 404; }', result)
        self.assertEqual(transform(result, 3010), result)

    def test_updates_localhost_and_preserves_trailing_path(self):
        source = 'server { location /api/ { proxy_pass http://localhost:3000/; } }'
        result = transform(source, '3020')
        self.assertEqual(result, 'server { location /api/ { proxy_pass http://127.0.0.1:3020/; } }')

    def test_rejects_missing_or_ambiguous_api_proxy(self):
        with self.assertRaises(ValueError):
            transform('server { location / { proxy_pass http://127.0.0.1:3000; } }', 3010)
        ambiguous = (
            'server {\n'
            '  location /api/ { proxy_pass http://127.0.0.1:3000; }\n'
            '  location ^~ /api/ { proxy_pass http://127.0.0.1:3000; }\n'
            '}'
        )
        with self.assertRaises(ValueError):
            transform(ambiguous, 3010)

    def test_rejects_invalid_ports(self):
        for bad in ('abc', '80', '70000', '-1', ''):
            with self.assertRaises(ValueError):
                parse_port(bad)


if __name__ == '__main__':
    unittest.main()
