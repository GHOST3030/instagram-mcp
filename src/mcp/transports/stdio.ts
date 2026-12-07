import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { logger } from '../../utils/logger.js';
import { createInstagramMcpServer } from '../server.js';
import type { McpToolDependencies } from '../tools/index.js';

export interface RunningStdioServer {
  server: McpServer;
  transport: StdioServerTransport;
  close: () => Promise<void>;
}

/**
 * Starts the Instagram MCP Server over STDIO transport.
 * All operational logging goes strictly to stderr via Pino; stdout is reserved
 * exclusively for MCP JSON-RPC frames.
 */
export async function startStdioServer(deps: McpToolDependencies): Promise<RunningStdioServer> {
  const { server, registeredTools } = createInstagramMcpServer(deps);
  const transport = new StdioServerTransport();

  await server.connect(transport);

  logger.info(
    {
      transport: 'stdio',
      toolCount: registeredTools.length,
    },
    'Instagram MCP server listening on STDIO',
  );

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    logger.info({ transport: 'stdio' }, 'Shutting down Instagram MCP STDIO server');
    await server.close();
  };

  return {
    server,
    transport,
    close,
  };
}
