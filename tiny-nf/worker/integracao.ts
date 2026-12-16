// Ponte entre as ferramentas de tiny-nf e o worker quetzalli-tiny já publicado.
// Empacotado com esbuild como IIFE (variável global QTZ_NF) e colado no fim do worker.js
// original; o trecho de registro em worker/montar.py põe as ferramentas na lista TOOLS.
import { ferramentas } from '../src/ferramentas.ts';
import { Tiny } from '../src/tiny.ts';

export interface ContextoWorker {
  env: any;
  /** função tiny(env, method, path, { body }) do worker */
  tiny: (env: any, method: string, path: string, req?: { body?: unknown }) => Promise<any>;
  /** função audit(env, tool, args, result) do worker */
  audit: (env: any, tool: string, args: unknown, result: unknown) => Promise<void>;
}

export function ferramentasDoWorker(ctx: () => Omit<ContextoWorker, 'env'>) {
  return ferramentas.map(f => ({
    name: f.name,
    write: f.description.startsWith('ESCRITA'),
    description: f.description,
    inputSchema: f.inputSchema,
    run: async (env: any, args: any) => {
      const { tiny, audit } = ctx();
      const cliente = new Tiny({
        chamarV3: (metodo, caminho, corpo) => tiny(env, metodo, caminho, corpo === undefined ? {} : { body: corpo }),
        tokenV2: env.TINY_API2_TOKEN,
      });
      const out: any = await f.handler(args, cliente);
      if (args?.confirmar === true && out?.executado) await audit(env, f.name, args, out);
      return out;
    },
  }));
}
