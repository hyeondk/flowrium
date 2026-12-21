const {reasoningEffortOptions}=require('./mobile/model-display.js');
const effortOrder=['none','minimal','low','medium','high','xhigh','max','ultra'];
function supportedEffort(requested,model,rows){
 if(!Array.isArray(rows))return undefined;
 const metadata=model?rows.find(row=>row&&(row.model===model||row.id===model)):rows.find(row=>row?.isDefault===true);
 const supported=reasoningEffortOptions(metadata).map(row=>row.reasoningEffort);
 if(!supported.length)return undefined;
 if(requested==='lowest-supported')return effortOrder.find(effort=>supported.includes(effort));
 if(supported.includes(requested))return requested;
 return supported.includes(metadata.defaultReasoningEffort)?metadata.defaultReasoningEffort:undefined;
}
module.exports={supportedEffort};
