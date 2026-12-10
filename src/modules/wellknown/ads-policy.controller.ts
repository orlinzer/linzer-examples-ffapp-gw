import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

const TEST_ADS_TXT_BODY = [
  '# Linzer Hub Authorized Digital Sellers (Sandbox / Google Official Test Publisher)',
  'google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0',
  '',
].join('\n');

@ApiTags('WellKnown')
@Controller()
export class AdsPolicyController {
  @Get('ads.txt')
  @Header('content-type', 'text/plain; charset=utf-8')
  @ApiOperation({ summary: 'Authorized Digital Sellers declaration for web test ad inventory (TEC-019)' })
  @ApiResponse({ status: 200, description: 'ads.txt content' })
  adsTxt(): string {
    return TEST_ADS_TXT_BODY;
  }

  @Get('app-ads.txt')
  @Header('content-type', 'text/plain; charset=utf-8')
  @ApiOperation({ summary: 'Authorized Digital Sellers declaration for mobile app inventory (TEC-019)' })
  @ApiResponse({ status: 200, description: 'app-ads.txt content' })
  appAdsTxt(): string {
    return TEST_ADS_TXT_BODY;
  }
}
