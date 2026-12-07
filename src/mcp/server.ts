import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { logger } from '../utils/logger.js';
import { registerAllTools, type McpToolDependencies } from './tools/index.js';

export const MCP_SERVER_NAME = 'instagram-mcp';
export const MCP_SERVER_VERSION = '1.0.0';

export interface CreatedMcpServer {
  server: McpServer;
  registeredTools: string[];
}

export function createInstagramMcpServer(deps: McpToolDependencies): CreatedMcpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  const registeredTools = registerAllTools(server, deps);

  logger.debug(
    { toolCount: registeredTools.length, tools: registeredTools },
    'Initialized Instagram MCP server instance',
  );

  return {
    server,
    registeredTools,
  };
}
