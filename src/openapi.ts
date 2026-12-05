import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

export function buildOpenApiDocument(app: INestApplication, version = '0.1.0'): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Linzer Hub Gateway API')
    .setDescription(
      'Public API Gateway for Linzer Examples Full Featured Application (Linzer Hub) powered by @ffapp/contracts.',
    )
    .setVersion(version)
    .addServer('https://localhost:8443', 'Local Nginx TLS Edge')
    .addServer('http://127.0.0.1:4000', 'Direct Gateway Dev')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);
  document.openapi = '3.1.0';
  return document;
}
