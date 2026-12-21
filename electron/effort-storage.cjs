const {validReasoningEffort}=require('./mobile/model-display.js');

// Version 261221_02 validates the original fields against this fixed list.
const legacyEfforts=new Set(['none','minimal','low','medium','high','xhigh','max','ultra']);
const extended=value=>validReasoningEffort(value)&&!legacyEfforts.has(value);

function selectionForDisk(record) {
  if(!extended(record?.effort))return record;
  const {effort,...values}=record;
  return {...values,catalogEffort:effort};
}

function selectionFromDisk(record) {
  if(!record||!Object.hasOwn(record,'catalogEffort'))return record;
  const {catalogEffort,...values}=record;
  if(values.effort===undefined&&extended(catalogEffort))values.effort=catalogEffort;
  return values;
}

function sessionForDisk(session) {
  return {...session,...(session.preferences&&{preferences:selectionForDisk(session.preferences)}),
    ...(session.queuedMessages&&{queuedMessages:session.queuedMessages.map(selectionForDisk)})};
}

function sessionFromDisk(session) {
  return {...session,...(session.preferences&&{preferences:selectionFromDisk(session.preferences)}),
    ...(Array.isArray(session.queuedMessages)&&{queuedMessages:session.queuedMessages.map(selectionFromDisk)})};
}

function registryForDisk(registry) {
  if(!registry.settings)return registry;
  const settings={...registry.settings};
  const catalogEfforts={};
  for(const key of ['effort','claudeEffort'])if(extended(settings[key])){
    catalogEfforts[key]=settings[key];
    delete settings[key];
  }
  if(settings.chatDefaults)settings.chatDefaults=selectionForDisk(settings.chatDefaults);
  return {...registry,settings,...(Object.keys(catalogEfforts).length&&{catalogEfforts})};
}

function registryFromDisk(registry) {
  if(!registry?.settings)return registry;
  const {catalogEfforts,...workspace}=registry;
  const settings={...workspace.settings};
  for(const key of ['effort','claudeEffort'])if(settings[key]===undefined&&extended(catalogEfforts?.[key])){
    settings[key]=catalogEfforts[key];
  }
  if(settings.chatDefaults)settings.chatDefaults=selectionFromDisk(settings.chatDefaults);
  return {...workspace,settings};
}

module.exports={registryForDisk,registryFromDisk,sessionForDisk,sessionFromDisk};
