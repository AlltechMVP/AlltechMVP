export const priorities=['Standard','High','Watch'];
export const accountKey=id=>'account-'+id;
export function checkAccount(input,contacts,client){
  const owner=input.owner.trim().toLowerCase();
  if(!/^\S+@\S+\.\S+$/.test(owner)||!priorities.includes(input.priority))throw Error('Enter an owner email and a priority.');
  if(input.contact&&!contacts.some(c=>String(c.clientId)===String(client)&&String(c.supabaseContactId)===String(input.contact)))
    throw Error('Choose a saved contact on this account.');
  return {...input,owner,summary:input.summary.trim()};
}
export function duplicateContact(rows,draft){
  const key=x=>String(x||'').trim().toLowerCase();
  return rows.some(c=>key(draft.email)?key(c.email)===key(draft.email):
    key(c.name)===key(draft.name)&&key(c.phone)===key(draft.phone));
}
export async function readOffice(db,kind,scope=null){
  const {data,error}=await db.rpc('office_list',{category:kind,entity:scope});
  if(error||!Array.isArray(data)||data.some(r=>r.kind!==kind||(scope!=null&&String(scope)!==String(r.scope))))
    throw Error('Records unavailable. Refresh before making changes.');
  return data;
}
export async function saveOffice(db,kind,scope,id,version,body){
  const {data,error}=await db.rpc('office_save',{category:kind,entity:scope,record_id:id,seen:version,payload:body});
  if(error||data?.id!==id||data.kind!==kind||String(data.scope)!==String(scope)||data.version!==version+1)
    throw Error('Save unconfirmed. Refresh and check for another edit before retrying.');
  return data;
}
