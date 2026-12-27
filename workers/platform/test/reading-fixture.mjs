// Offline test binding. Require the real provider input shape. The
// deterministic fixture cannot serve tasks other than the examples here.
export const question = 'Which line confirms the Friday release?'
export const body = 'A Thursday draft.\n  Friday release approved by June. \nA plan for next month.'
export const model = `import {WorkerEntrypoint} from 'cloudflare:workers'
export class Inference extends WorkerEntrypoint{
  async run(name,request){
    if(name!=='@cf/zai-org/glm-4.7-flash'||request.store!==false||request.tools||request.max_tokens!==128||
      request.messages?.length!==2||request.response_format.json_schema.strict!==true)throw Error('Unexpected provider request')
    const {request:q,records}=JSON.parse(request.messages[1].content)
    if(q==='Service unavailable')throw Error('fixture provider unavailable')
    if(![${JSON.stringify(question)},'No evidence'].includes(q)||records.length!==3||records[1][1]!=='Friday release approved by June.')throw Error('Unexpected sources')
    return {choices:[{finish_reason:'stop',message:{content:q==='No evidence'?'{"ids":[]}':'{"ids":[2]}'}}],
     usage:{prompt_tokens:280,completion_tokens:8,total_tokens:288}}
  }
}`
