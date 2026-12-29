import { LinkTo } from '@ember/routing';
import { LinkToExternal } from '@veneer-ts/engines';
import Buyer from '../components/buyer.gjs';

<template>
  <h1>Shop</h1>
  <Buyer />
  <nav aria-label="Shop">
    <LinkTo @route="cart">Cart</LinkTo>
    <LinkToExternal @route="post" @model="9">Post 9</LinkToExternal>
  </nav>
  {{outlet}}
</template>
